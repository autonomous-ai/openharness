#!/usr/bin/env python3
"""The speech bubble with its "?" in the round's Needs you pill (#4940), as an ht_icon_t.

    python3 devices/harness-device/firmware/scripts/gen_needs_bubble.py          # write
    python3 devices/harness-device/firmware/scripts/gen_needs_bubble.py --check  # fail if stale

Writes main/ui/habitat/needs_bubble.c and .h: `ht_icon_needs_bubble`, 28 x 28, RGB565 in panel order plus alpha, as
lvgl_icons.c holds the engine marks (ht_icon draws it with LVGL's blend).

The shape is the approved mockup's (devices/harness-device/mockup/needs-visible/index.html, `bubbleAt` in the x1.5
column: k = 1.5, ih = 14k = 21, bw = 1.3 ih), with the body's top-left at the icon's (0, 0):
- body (0, 0)-(27.3, 21); each corner a quadratic curve from 6.3 px along both edges with the corner as its control
  point, as the mockup's SVG `Q` draws it (slightly tighter than a circular radius 6.3);
- tail from (13.944, 21) to the tip (6.384, 27.3) and back up to (7.644, 21): t = 0.3 h, at 0.28 of the width;
- fill #1b1206;
- "?" in Inter-Bold.ttf (devices/harness-pro/firmware/fonts, read in place: Inter 4.1 wght 700, OFL 1.1 in that
  folder's LICENSE-Inter.txt; the mockup asks 800, the round's count face is the same 700), 16.8 px (0.8 h), its
  advance centred on x 13.65 (w / 2), baseline at y 16.38 (0.78 h), #ff9f1c. The run stops when the font's sha256
  is not FONT_SHA256, gen_focus_faces.py's COUNT_SHA256 for the same file.
The pill places it at (pill_x + 19, pill_top + 11).

Drawn at 8x and reduced with a box filter: the body is sampled at each subpixel's centre (64 per pixel), the "?" is
Pillow's coverage at 8x. A pixel's alpha is its body coverage, so outside the shape it is 0 and the pill's orange shows
through with no seam; its colour is the ink and the orange mixed in RGB565 by the "?"'s share of that coverage, so a
pixel wholly in the ink or in the "?" is exactly ht_rgb() of that colour.
"""
import hashlib
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

root = Path(__file__).resolve().parents[1]
FONT = root.parents[1] / 'harness-pro/firmware/fonts/Inter-Bold.ttf'
FONT_SHA256 = '288316099b1e0a47a4716d159098005eef7c0066921f34e3200393dbdb01947f'
SS = 8
SIZE = 28
INK, ORANGE = 0x1b1206, 0xff9f1c

# The mockup's bubbleAt(x, y, w, h) at k = 1.5.
H = 14 * 1.5
W = H * 1.3
R = H * 0.3
TX = W * 0.28
T = H * 0.3
Q_SIZE, Q_X, Q_BASE = H * 0.8, W / 2, H * 0.78


def outline():
    """The mockup's path, its quadratic corners cut into short lines (in icon pixels)."""
    pts = [(R, 0.0)]

    def line(x, y):
        pts.append((x, y))

    def quad(cx, cy, x, y, n=32):
        x0, y0 = pts[-1]
        for i in range(1, n + 1):
            s = i / n
            pts.append(((1 - s) ** 2 * x0 + 2 * s * (1 - s) * cx + s * s * x,
                        (1 - s) ** 2 * y0 + 2 * s * (1 - s) * cy + s * s * y))
    line(W - R, 0)
    quad(W, 0, W, R)
    line(W, H - R)
    quad(W, H, W - R, H)
    line(TX + T, H)
    line(TX - T * 0.2, H + T)
    line(TX, H)
    line(R, H)
    quad(0, H, 0, H - R)
    line(0, R)
    quad(0, 0, R, 0)
    return pts


def body_mask():
    """1 where a subpixel's centre is inside the outline (even-odd, by scanline)."""
    n = SIZE * SS
    pts = outline()
    edges = list(zip(pts, pts[1:] + pts[:1]))
    mask = [bytearray(n) for _ in range(n)]
    for j in range(n):
        yc = (j + 0.5) / SS
        xs = sorted(x0 + (yc - y0) * (x1 - x0) / (y1 - y0)
                    for (x0, y0), (x1, y1) in edges if (y0 <= yc < y1) or (y1 <= yc < y0))
        for xa, xb in zip(xs[0::2], xs[1::2]):
            for i in range(max(0, int(xa * SS - 0.5)), min(n, int(xb * SS + 0.5) + 1)):
                if xa <= (i + 0.5) / SS < xb:
                    mask[j][i] = 1
    return mask


def question_mask():
    font = ImageFont.truetype(str(FONT), Q_SIZE * SS)
    im = Image.new('L', (SIZE * SS, SIZE * SS), 0)
    ImageDraw.Draw(im).text((Q_X * SS, Q_BASE * SS), '?', font=font, fill=255, anchor='ms')
    return im


def rgb565(c):
    return ((c >> 8) & 0xf800) | ((c >> 5) & 0x07e0) | ((c >> 3) & 0x1f)


def mix565(a, b, f):
    """RGB565 a towards b by f in 0..1, per channel, rounded."""
    out = 0
    for shift, bits in ((11, 0x1f), (5, 0x3f), (0, 0x1f)):
        ca, cb = (a >> shift) & bits, (b >> shift) & bits
        out |= int(ca + (cb - ca) * f + 0.5) << shift
    return out


def pixels():
    body, q = body_mask(), question_mask().load()
    ink, orange = rgb565(INK), rgb565(ORANGE)
    px, alpha = [], []
    for y in range(SIZE):
        for x in range(SIZE):
            cover = mark = 0
            for j in range(y * SS, y * SS + SS):
                for i in range(x * SS, x * SS + SS):
                    if body[j][i]:
                        cover += 1
                        mark += q[i, j]
            a = (cover * 255 + SS * SS // 2) // (SS * SS)
            v = mix565(ink, orange, mark / (cover * 255)) if a else 0
            px.append(((v << 8) | (v >> 8)) & 0xffff)
            alpha.append(a)
    return px, alpha


def generate():
    px, alpha = pixels()
    rows = lambda vals: ''.join('    ' + ','.join(map(str, vals[y * SIZE:(y + 1) * SIZE])) + ',\n' for y in range(SIZE))
    c = ('// Generated by scripts/gen_needs_bubble.py. Do not edit.\n'
         '// The Needs you pill\'s speech bubble with its "?": the mockup\'s x1.5 bubbleAt, drawn at 8x and box-filtered.\n'
         '#include "needs_bubble.h"\n'
         f'static const uint16_t needs_bubble_px[{SIZE * SIZE}] = {{\n{rows(px)}}};\n'
         f'static const uint8_t needs_bubble_a[{SIZE * SIZE}] = {{\n{rows(alpha)}}};\n'
         f'const ht_icon_t ht_icon_needs_bubble = {{{SIZE},{SIZE},needs_bubble_px,needs_bubble_a}};\n')
    h = ('// Generated by scripts/gen_needs_bubble.py. Do not edit.\n'
         '#pragma once\n'
         '#include "terminal.h"\n'
         '// 28 x 28; the body\'s top-left is (0, 0), the tail reaches down-left to row 27.\n'
         'extern const ht_icon_t ht_icon_needs_bubble;\n')
    return {'needs_bubble.c': c, 'needs_bubble.h': h}


def main():
    sha = hashlib.sha256(FONT.read_bytes()).hexdigest()
    if sha != FONT_SHA256:
        sys.exit(f'{FONT}: sha256 {sha}, expected {FONT_SHA256} (Inter 4.1 Bold)')
    files = generate()
    out = root / 'main/ui/habitat'
    if '--check' in sys.argv[1:]:
        stale = [name for name, text in files.items()
                 if not (out / name).exists() or (out / name).read_text() != text]
        for name in stale:
            print(f'stale: {name}: run scripts/gen_needs_bubble.py', file=sys.stderr)
        return 1 if stale else 0
    for name, text in files.items():
        (out / name).write_text(text)
        print(f'wrote {out / name}')
    return 0


if __name__ == '__main__':
    sys.exit(main())

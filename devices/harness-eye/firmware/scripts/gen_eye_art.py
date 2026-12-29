#!/usr/bin/env python3
"""Bakes the Eye's face and icons into main/screens/eye_art.c from the approved mockup's own SVG shapes.

The mockup is harness-eye-ui.html (#5146), kept outside the repository; SYMBOLS below copies, verbatim, its symbols
pet, pet-happy, pet-sleep, i-eyeoff and i-sun. Each is drawn with Pillow at 4x and scaled down by area (BOX): each
pixel's 16-sample coverage, as a browser's anti-aliasing gives. LANCZOS was tried and rings: its overshoot lit the
icons' strokes above their ink. Geometry only, no font, so the output is the same on macOS and Linux.
Run again only when the shapes change: python3 scripts/gen_eye_art.py [--check]"""
import math
import os
import re
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

from PIL import Image, ImageDraw

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = Path(HERE, '../main/screens/eye_art.c')
SS = 4               # supersampling before the step down
STEPS = 32           # segments per flattened curve or arc

SYMBOLS = '''<svg>
    <symbol id="pet" viewBox="0 0 160 140">
      <path d="M22 118 Q22 34 80 34 Q138 34 138 118 Z" fill="#e8e8ed"/>
      <ellipse cx="80" cy="122" rx="60" ry="8" fill="#000" opacity=".35"/>
      <circle cx="58" cy="82" r="15" fill="#0a0a0c"/><circle cx="102" cy="82" r="15" fill="#0a0a0c"/>
      <circle cx="62" cy="77" r="5" fill="#fff"/><circle cx="106" cy="77" r="5" fill="#fff"/>
      <path d="M72 104 q8 6 16 0" stroke="#0a0a0c" stroke-width="3.5" fill="none" stroke-linecap="round"/>
    </symbol>
    <symbol id="pet-sleep" viewBox="0 0 160 140">
      <path d="M22 118 Q22 46 80 46 Q138 46 138 118 Z" fill="#c7c7cc"/>
      <ellipse cx="80" cy="122" rx="60" ry="8" fill="#000" opacity=".35"/>
      <path d="M46 88 q12 8 24 0 M90 88 q12 8 24 0" stroke="#0a0a0c" stroke-width="4" fill="none" stroke-linecap="round"/>
    </symbol>
    <symbol id="pet-happy" viewBox="0 0 160 140">
      <path d="M22 118 Q22 34 80 34 Q138 34 138 118 Z" fill="#e8e8ed"/>
      <ellipse cx="80" cy="122" rx="60" ry="8" fill="#000" opacity=".35"/>
      <path d="M46 86 q12 -14 24 0 M90 86 q12 -14 24 0" stroke="#0a0a0c" stroke-width="4.5" fill="none" stroke-linecap="round"/>
      <path d="M68 100 q12 12 24 0" stroke="#0a0a0c" stroke-width="3.5" fill="none" stroke-linecap="round"/>
    </symbol>
    <symbol id="i-eyeoff" viewBox="0 0 24 24"><path d="M3 3l18 18M10.6 5.1A10 10 0 0 1 12 5c6.4 0 10 7 10 7a17 17 0 0 1-3.2 4M6.6 6.6A17 17 0 0 0 2 12s3.6 7 10 7a9.7 9.7 0 0 0 5.4-1.6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></symbol>
    <symbol id="i-sun" viewBox="0 0 24 24"><circle cx="12" cy="12" r="4" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></symbol>
</svg>'''

# C name, mockup symbol, size on the glass, the icon's currentColor: as the mockup draws each (a face at its viewBox,
# Eye off's icon at 56 x 56 in its muted grey, Too dark's sun at 32 x 32 in its warn amber)
ART = [('eye_face', 'pet', 160, 140, None), ('eye_face_happy', 'pet-happy', 160, 140, None),
       ('eye_face_sleep', 'pet-sleep', 160, 140, None), ('eye_icon_eyeoff', 'i-eyeoff', 56, 56, '#8e8e93'),
       ('eye_icon_sun', 'i-sun', 32, 32, '#ffb340')]


def arc(p0, rx, ry, phi, large, sweep, p1):
    """SVG's endpoint arc converted to its centre form (SVG 1.1 F.6.5), flattened; p0 excluded."""
    if p0 == p1:
        return []
    if not rx or not ry:
        return [p1]
    rx, ry, phi = abs(rx), abs(ry), math.radians(phi)
    c, s = math.cos(phi), math.sin(phi)
    dx, dy = (p0[0] - p1[0]) / 2, (p0[1] - p1[1]) / 2
    x1, y1 = c * dx + s * dy, -s * dx + c * dy
    k = x1 * x1 / (rx * rx) + y1 * y1 / (ry * ry)
    if k > 1:
        rx, ry = rx * math.sqrt(k), ry * math.sqrt(k)
    num = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1
    f = math.sqrt(max(0, num) / (rx * rx * y1 * y1 + ry * ry * x1 * x1)) * (-1 if large == sweep else 1)
    cx1, cy1 = f * rx * y1 / ry, -f * ry * x1 / rx
    cx, cy = c * cx1 - s * cy1 + (p0[0] + p1[0]) / 2, s * cx1 + c * cy1 + (p0[1] + p1[1]) / 2
    t0 = math.atan2((y1 - cy1) / ry, (x1 - cx1) / rx)
    dt = math.atan2((-y1 - cy1) / ry, (-x1 - cx1) / rx) - t0
    if sweep and dt < 0:
        dt += 2 * math.pi
    elif not sweep and dt > 0:
        dt -= 2 * math.pi
    pts = []
    for i in range(1, STEPS + 1):
        t = t0 + dt * i / STEPS
        ex, ey = rx * math.cos(t), ry * math.sin(t)
        pts.append((cx + c * ex - s * ey, cy + s * ex + c * ey))
    return pts


def bezier(ctrl):
    """A quadratic or cubic Bézier through its control points, flattened; the first point excluded."""
    pts = []
    for i in range(1, STEPS + 1):
        t, q = i / STEPS, list(ctrl)
        while len(q) > 1:
            q = [(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t) for a, b in zip(q, q[1:])]
        pts.append(q[0])
    return pts


def path(d):
    """Subpaths [(points, closed)] for the commands these symbols use: M L H V Q C S A Z and their lower case."""
    toks = re.findall(r'[A-Za-z]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?', d)
    subs, pts, cur, start, last_c2, i, cmd = [], [], (0.0, 0.0), (0.0, 0.0), None, 0, ''
    arity = {'M': 2, 'L': 2, 'H': 1, 'V': 1, 'Q': 4, 'C': 6, 'S': 4, 'A': 7, 'Z': 0}
    while i < len(toks):
        if toks[i].isalpha():
            cmd, i = toks[i], i + 1
        n = arity[cmd.upper()]
        a = [float(t) for t in toks[i:i + n]]
        i += n
        rel = cmd.islower()
        ox, oy = cur if rel else (0.0, 0.0)
        u, c2 = cmd.upper(), None
        if u == 'M':
            if len(pts) > 1:
                subs.append((pts, False))
            cur = start = (ox + a[0], oy + a[1])
            pts = [cur]
            cmd = 'l' if rel else 'L'   # further pairs after a move are lines
        elif u == 'Z':
            subs.append((pts, True))
            cur, pts = start, [start]
        elif u in 'LHV':
            x = cur[0] if u == 'V' else ox + a[0]
            y = cur[1] if u == 'H' else oy + a[-1]
            cur = (x, y)
            pts.append(cur)
        elif u == 'Q':
            q = [cur, (ox + a[0], oy + a[1]), (ox + a[2], oy + a[3])]
            pts += bezier(q)
            cur = q[-1]
        elif u in 'CS':
            # S reflects the last cubic's second control point, or starts at the current point after any other
            c1 = (2 * cur[0] - last_c2[0], 2 * cur[1] - last_c2[1]) if u == 'S' and last_c2 else cur
            if u == 'C':
                c1, a = (ox + a[0], oy + a[1]), a[2:]
            q = [cur, c1, (ox + a[0], oy + a[1]), (ox + a[2], oy + a[3])]
            pts += bezier(q)
            cur, c2 = q[-1], q[2]
        elif u == 'A':
            end = (ox + a[5], oy + a[6])
            pts += arc(cur, a[0], a[1], a[2], int(a[3]), int(a[4]), end)
            cur = end
        last_c2 = c2
    if len(pts) > 1:
        subs.append((pts, False))
    return subs


def ellipse(cx, cy, rx, ry):
    return [([(cx + rx * math.cos(2 * math.pi * i / 128), cy + ry * math.sin(2 * math.pi * i / 128))
              for i in range(128)], True)]


def stroke(draw, subs, w):
    """Each segment as a band, with a disc at every point: the round caps every stroke here asks for. Joins come out
    round too; the eye-off's one default (miter) join differs from that by well under a pixel at 56 px."""
    r = w / 2
    for pts, closed in subs:
        seq = pts + [pts[0]] if closed else pts
        for (x0, y0), (x1, y1) in zip(seq, seq[1:]):
            L = math.hypot(x1 - x0, y1 - y0)
            if L:
                nx, ny = -(y1 - y0) / L * r, (x1 - x0) / L * r
                draw.polygon([(x0 + nx, y0 + ny), (x1 + nx, y1 + ny), (x1 - nx, y1 - ny), (x0 - nx, y0 - ny)], fill=255)
        for x, y in seq:
            draw.ellipse([x - r, y - r, x + r, y + r], fill=255)


def render(symbol, w, h, ink):
    """The symbol as straight RGBA, w x h, its currentColor drawn in ink."""
    vb = [float(v) for v in symbol.get('viewBox').split()]
    k = SS * w / vb[2]
    big = (w * SS, h * SS)
    out = Image.new('RGBA', big, (0, 0, 0, 0))
    for el in symbol:
        tag, g = el.tag, el.get
        if tag == 'path':
            subs = path(g('d'))
        elif tag == 'circle':
            subs = ellipse(float(g('cx')), float(g('cy')), float(g('r')), float(g('r')))
        else:
            subs = ellipse(float(g('cx')), float(g('cy')), float(g('rx')), float(g('ry')))
        subs = [([((x - vb[0]) * k, (y - vb[1]) * k) for x, y in pts], closed) for pts, closed in subs]
        opacity = float(g('opacity', '1'))
        # A path with no fill here is only the sun's open rays, whose SVG fill has no area, so no fill means none.
        for paint, is_stroke in ((g('fill'), False), (g('stroke'), True)):
            if not paint or paint == 'none':
                continue
            mask = Image.new('L', big, 0)
            draw = ImageDraw.Draw(mask)
            if is_stroke:
                stroke(draw, subs, float(g('stroke-width', '1')) * k)
            else:
                for pts, _ in subs:
                    draw.polygon(pts, fill=255)
            colour = ink if paint == 'currentColor' else paint
            layer = Image.new('RGBA', big, colour)
            layer.putalpha(mask.point(lambda v: round(v * opacity)))
            out = Image.alpha_composite(out, layer)
    return out.resize((w, h), Image.BOX)   # Pillow resizes RGBA premultiplied, so edges keep their colour


def rgb565(r, g, b):
    return ((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3)


def bake():
    symbols = {s.get('id'): s for s in ET.fromstring(SYMBOLS)}
    c = ['// Generated by scripts/gen_eye_art.py from the mockup\'s shapes. Do not edit.',
         '// px is RGB565 in native order (what ht_pro_image wants), a is alpha.', '#include "eye_art.h"', '']
    for name, sid, w, h, ink in ART:
        im = render(symbols[sid], w, h, ink)
        b = im.tobytes()
        data = [tuple(b[i:i + 4]) for i in range(0, len(b), 4)]
        px = [rgb565(r, g, b) if a else 0 for r, g, b, a in data]
        al = [a for *_, a in data]
        rows = lambda v: ''.join('    ' + ','.join(map(str, v[y * w:(y + 1) * w])) + ',\n' for y in range(h))
        c += [f'static const uint16_t {name}_px[{w * h}] = {{\n{rows(px)}}};',
              f'static const uint8_t {name}_a[{w * h}] = {{\n{rows(al)}}};',
              f'const ht_pro_bitmap_t {name} = {{{name}_px, {name}_a, {w}, {h}, 0, NULL}};', '']
    return '\n'.join(c)


if __name__ == '__main__':
    text = bake()
    if '--check' in sys.argv:
        sys.exit(0 if OUT.exists() and OUT.read_text() == text else 'eye_art.c is stale: run scripts/gen_eye_art.py')
    OUT.write_text(text)

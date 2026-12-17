#!/usr/bin/env python3
"""Mockup #5643 (scratch branch, never merged): bake the round-2 art of the leader's two asks as coverage maps.

    python3 test/mock_art.py <out.inc>

The Pro's own hand: drawn large (8x) with Pillow and brought down with LANCZOS, as scripts/gen_app_icons.py and
scripts/pod_gen_logos.py bake the app icons and engine logos. Every map is alpha alone; pod_render fills it with a colour
at run time (ph_talk.c's spark() pattern: one coverage, any ink), so one bake serves every engine's colour. The glows'
alpha is ordered-dithered (4 x 4 Bayer, as pod_grad_aa_dither) so a faint halo over black does not band in RGB565.

Writes one C include: enum MA_* and MOCK_ART[] = {w, h, alpha}. pod_render.py runs it and builds with it under PH_MOCKUP.
"""
import math
import sys
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFilter

SS = 8   # the supersample every map is drawn at
BAYER = ((0, 8, 2, 10), (12, 4, 14, 6), (3, 11, 1, 9), (15, 7, 13, 5))
# Glyph sizes: the tray's 132 px discs, the orbs' 88 px, the fan's 116 px.
TRAY_G, ORB_G, FAN_G = 56, 44, 50


def canvas(side: int):
    im = Image.new("L", (side * SS, side * SS), 0)
    return im, ImageDraw.Draw(im)


def u(v: float, side: int) -> float:
    """Design units (a 64 grid) to supersampled px."""
    return v * side * SS / 64


def stroke(d, pts, w, side):
    """A polyline w units wide with round caps and joins."""
    pts = [(u(x, side), u(y, side)) for x, y in pts]
    ww = u(w, side)
    d.line(pts, fill=255, width=round(ww), joint="curve")
    for x, y in (pts[0], pts[-1]):
        d.ellipse((x - ww / 2, y - ww / 2, x + ww / 2, y + ww / 2), fill=255)


def down(im: Image.Image, side: int) -> Image.Image:
    return im.resize((side, side), Image.LANCZOS)


def status(side: int) -> Image.Image:
    """Status: a checklist, two rows done and one open (the tab's tasks, where each stands)."""
    im, d = canvas(side)
    for i, y in enumerate((15, 32, 49)):
        if i < 2:
            stroke(d, [(5, y), (10, y + 5), (19, y - 5)], 5.6, side)
        else:
            r, w = u(5.2, side), u(4.2, side)
            cx, cy = u(12, side), u(y, side)
            d.ellipse((cx - r - w / 2, cy - r - w / 2, cx + r + w / 2, cy + r + w / 2), fill=255)
            d.ellipse((cx - r + w / 2, cy - r + w / 2, cx + r - w / 2, cy + r - w / 2), fill=0)
        stroke(d, [(28, y), (59 - i * 7, y)], 5.6, side)
    return down(im, side)


def hand(side: int) -> Image.Image:
    """Needs me: a raised hand, four fingers apart and the thumb out."""
    im, d = canvas(side)
    d.rounded_rectangle((u(15, side), u(28, side), u(49, side), u(60, side)), radius=u(13, side), fill=255)
    fw = 7.6
    for cx, top in ((19.6, 12), (28.4, 5.5), (37.2, 8), (45.6, 15)):
        d.rounded_rectangle((u(cx - fw / 2, side), u(top, side), u(cx + fw / 2, side), u(40, side)), radius=u(fw / 2, side), fill=255)
    stroke(d, [(19, 48), (7.5, 31)], 8.4, side)
    gaps, g = canvas(side)
    for gx, top in ((24, 14), (32.8, 9), (41.4, 14)):
        stroke(g, [(gx, top - 10), (gx, 34)], 1.4, side)
    return ImageChops.subtract(down(im, side), down(gaps, side))


def smooth(e0: float, e1: float, x: float) -> float:
    t = min(1.0, max(0.0, (x - e0) / (e1 - e0)))
    return t * t * (3 - 2 * t)


def radial(side: int, f, dither: bool) -> Image.Image:
    """A map from f(r) in 0..1 of the distance from the centre in px; dithered when asked."""
    im = Image.new("L", (side, side), 0)
    px = im.load()
    c = (side - 1) / 2
    for y in range(side):
        for x in range(side):
            a = 255 * f(math.hypot(x - c, y - c))
            if dither and 0 < a < 255:
                a += (BAYER[y % 4][x % 4] / 15 - 0.5) * 8
            px[x, y] = max(0, min(255, round(a)))
    return im


def glow(side: int, r0: float, r1: float) -> Image.Image:
    """A halo round a disc of radius r0: full at its edge, falling off smoothly to nothing at r1 (opacity sets its strength), and
    empty 3 px inside the edge, where the disc covers it (the raster skips an empty pixel; a covered one would be blended for nothing)."""
    return radial(side, lambda r: 0 if r < r0 - 3 else (1 - smooth(r0 - 4, r1, r)) ** 1.8, True)


def disc_mask(side: int) -> Image.Image:
    """The orb's own edge, anti-aliased: what every orb layer is cut to."""
    im, d = canvas(side)
    d.ellipse((SS * 0.5, SS * 0.5, side * SS - SS * 0.5, side * SS - SS * 0.5), fill=255)
    return down(im, side)


def orb_layer(side: int, f) -> Image.Image:
    """An orb layer from f(dx, dy) in 0..1 (the unit disc), cut to the orb's edge."""
    S = side * SS
    im = Image.new("L", (S, S), 0)
    px = im.load()
    c, R = (S - 1) / 2, S / 2
    for y in range(0, S, 2):
        for x in range(0, S, 2):
            dx, dy = (x - c) / R, (y - c) / R
            if dx * dx + dy * dy <= 1.02:
                v = max(0, min(255, round(255 * f(dx, dy))))
                px[x, y] = px[x + 1, y] = px[x, y + 1] = px[x + 1, y + 1] = v
    return ImageChops.multiply(down(im, side), disc_mask(side))


def orb_spec(side: int) -> Image.Image:
    """The orb's highlight: a soft ellipse in its upper third."""
    S = side * SS
    im = Image.new("L", (S, S), 0)
    ImageDraw.Draw(im).ellipse((S * 0.26, S * 0.07, S * 0.74, S * 0.36), fill=255)
    return ImageChops.multiply(down(im.filter(ImageFilter.GaussianBlur(S * 0.05)), side), disc_mask(side))


def rim(r: int, right: bool) -> Image.Image:
    """The tray's top corner, r x r: a 1.5 px line along its arc (the hairline of light round it)."""
    im, d = canvas(r)
    R, w = r * SS, 1.5 * SS
    box = (-R, 0, R, 2 * R) if right else (0, 0, 2 * R, 2 * R)
    d.ellipse(box, fill=255)
    d.ellipse((box[0] + w, box[1] + w, box[2] - w, box[3] - w), fill=0)
    return down(im, r)


def art() -> list:
    """(name, image) in the enum's order."""
    out = []
    for g in (TRAY_G, ORB_G, FAN_G):
        out += [(f"STATUS_{g}", status(g)), (f"HAND_{g}", hand(g))]
    out += [
        ("GLOW_TRAY", glow(232, 66, 112)),      # around a 132 px disc
        ("GLOW_ORB", glow(208, 44, 102)),       # around an 88 px orb
        ("GLOW_FAN", glow(212, 58, 104)),       # around a 116 px disc
        ("ORB_DEEP", orb_layer(88, lambda dx, dy: math.exp(-(dx * dx + (dy - 0.55) ** 2) / 0.50))),   # the engine's deep colour, lit from low inside
        ("ORB_CORE", orb_layer(88, lambda dx, dy: max(0.0, math.exp(-(dx * dx + (dy - 0.62) ** 2) / 0.22) - 0.15) / 0.85)),
        ("ORB_RIM", orb_layer(88, lambda dx, dy: smooth(0.78, 1.0, math.hypot(dx, dy)) * smooth(-0.1, 0.9, dy))),   # light caught at its foot
        ("ORB_TOP", orb_layer(88, lambda dx, dy: smooth(0.86, 1.0, math.hypot(dx, dy)) * smooth(0.2, -0.9, dy))),    # a cool edge on top
        ("ORB_SPEC", orb_spec(88)),
        ("ORB_DISC", disc_mask(88)),           # the glass itself, what the body's alpha is
        ("RIM_L", rim(44, False)), ("RIM_R", rim(44, True)),
    ]
    return out


def main() -> int:
    if len(sys.argv) != 2:
        print(__doc__)
        return 2
    items = art()
    c = ["// Generated by test/mock_art.py (mockup #5643, scratch). Do not edit.", "",
         "enum { " + ", ".join(f"MA_{n}" for n, _ in items) + ", MA_N };"]
    for n, im in items:
        c.append(f"static const uint8_t ma_{n.lower()}[{im.width * im.height}] = {{{','.join(map(str, im.tobytes()))}}};")
    c.append("static const struct { uint16_t w, h; const uint8_t *a; } MOCK_ART[MA_N] = {")
    c += [f"    {{{im.width}, {im.height}, ma_{n.lower()}}}," for n, im in items]
    c += ["};", ""]
    Path(sys.argv[1]).write_text("\n".join(c))
    return 0


if __name__ == "__main__":
    sys.exit(main())

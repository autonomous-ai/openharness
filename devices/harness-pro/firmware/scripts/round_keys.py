"""The round dial's keys for LIVE, drawn for gen_live_art.py --round: a face that is light at its top, a gleam along its upper edge, and the dark
ring it moves in, as in the mockup that Diego chose on 2026-12-31. The Pro's keys are traced pictures and too large for that glass."""
import math

DISC, FACE, WELL = 150, 71, 75            # a key's picture, and how far its face and the dark ring around it reach from the middle
SHADE_W, SHADE_H, SHADE_LEFT = 160, 168, 5   # what a key does to what lies around it, and how far to the left of its picture that begins
MIDDLE = 82                               # POD_KEY_FACE of the round dial: what a figure is measured from
BLACK = ((59, 61, 68), (28, 29, 33), .6)  # at the top, at the bottom, and from where on it is that
LIT = ((47, 174, 115), (14, 92, 58), .7)
UNLIT = ((30, 58, 48), (9, 36, 24), .7)
RING = (8, 9, 11)
KEYS = ((BLACK, 0), (BLACK, .5), (BLACK, 1), (LIT, .5), (LIT, 1), (UNLIT, 0), (LIT, 0))   # in the order of the struct: colours, and how far it is pressed


def unit(v):
    return min(max(v, 0), 1)


def disc(colours, pressed, lin, srgb, grain):
    """Pressed, it is smaller, lower and in the ring's shadow. Each point is the mean of nine, as light."""
    top, low, ends = colours
    r, down, out = FACE * (1 - .05 * pressed), 3 * pressed, bytearray()
    light = [lin(v / 2550) for v in range(2551)]
    places = [(i + .5) / 3 - DISC / 2 for i in range(3 * DISC)]
    for y in range(DISC):
        for x in range(DISC):
            c = [0, 0, 0]
            for v in places[3 * y:3 * y + 3]:
                for u in places[3 * x:3 * x + 3]:
                    p = RING
                    if math.hypot(u, v - down) < r:
                        t = unit((v - down + r) / (2 * r * ends))
                        gleam = unit(math.hypot(u, v - down - 2) - r + 1) * .18 * (1 - pressed)
                        dark = unit((math.hypot(u, v - down - 5) - r + 10) / 10) * .67 * pressed
                        p = [(q + (255 - q) * gleam) * (1 - dark) for q in (a + (b - a) * t for a, b in zip(top, low))]
                    for n in range(3):
                        c[n] += light[round(10 * p[n])]
            at = (grain[(y & 3) << 2 | x & 3] + .5) / 16
            red, green, blue = (int(srgb(a / 9) * most + at) for a, most in zip(c, (31, 63, 31)))
            out += (red << 11 | green << 5 | blue).to_bytes(2, 'little')
    return bytes(out)


def shade():
    """What stays of the light around a key, of 255: 0 where the key is, and less than all of it in its shadow, which falls 7 points down."""
    out = bytearray()
    for y in range(SHADE_H):
        for x in range(SHADE_W):
            u, v = x + .5 - SHADE_LEFT - DISC / 2, y + .5 - DISC / 2
            t = unit((math.hypot(u, v - 7) - FACE + 7) / 14)
            out.append(round(255 * (1 - unit(WELL + .5 - math.hypot(u, v))) * (1 - .6 * (1 - t * t * (3 - 2 * t)))))
    return bytes(out)


def art(lin, srgb, grain):
    return b''.join(disc(*key, lin, srgb, grain) for key in KEYS) + shade()


def fits(x, y, w, h):
    """A figure's picture lies on the key's, as high and as low as it nods."""
    assert x >= -DISC // 2 and x + w <= DISC // 2 and MIDDLE + y >= 4 and MIDDLE + y + h + 3 <= DISC, (x, y, w, h)


def trimmed(w, h, points):
    """A figure's picture without the empty points at both ends of its rows, a third of them all: a word for each row (from | to << 8 | where it lies << 16, in words), then the rows."""
    head, rows = bytearray(), bytearray()
    for y in range(h):
        row = points[4 * w * y:4 * w * (y + 1)]
        there = [x for x in range(w) if any(row[4 * x:4 * x + 4])] or [0]
        first, to = there[0], there[-1] + 1
        head += (first | to << 8 | (h + len(rows) // 4) << 16).to_bytes(4, 'little')
        rows += row[4 * first:4 * to]
    return bytes(head + rows)


def whole(w, h, picture):
    """And back."""
    out = bytearray(4 * w * h)
    for y in range(h):
        word = int.from_bytes(picture[4 * y:4 * y + 4], 'little')
        first, to, at = word & 255, word >> 8 & 255, word >> 16
        out[4 * (w * y + first):4 * (w * y + to)] = picture[4 * at:4 * (at + to - first)]
    return bytes(out)


STRUCT = f'''enum {{ LIVE_TILE_W = {DISC}, LIVE_TILE_H = {DISC}, LIVE_SHADE_W = {SHADE_W}, LIVE_SHADE_H = {SHADE_H}, LIVE_SHADE_LEFT = {SHADE_LEFT} }};
typedef uint16_t live_tile_t[LIVE_TILE_W * LIVE_TILE_H];   // a round key and the dark ring around it. Its corners are not drawn
typedef struct {{
    live_tile_t up, half, down;     // black
    live_tile_t lit_half, lit_down; // green, its lamp full
    live_tile_t out, lit;           // green, at rest: its lamp out, and full
    uint8_t shade[LIVE_SHADE_W * LIVE_SHADE_H];   // what stays of the light around it, of 255: 0 where the key itself is
'''

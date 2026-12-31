#!/usr/bin/env python3
"""The pictures of Live's keys and of the figures on them -> main/pod/live_art.{c,h}, which pod_key.c unpacks into PSRAM.

    python3 scripts/gen_live_art.py [--round] [--check]

The keys and their plate are assets/live/*.png, ivory keycaps, and green light round their foot for news, traced on 2026-12-31: 5, 6 and
5 bits a colour with the grain that pod_key.c puts on what it mixes, so they must stay as they are. The figures are cut from the firmware's own
pets by scripts/live_figures.c: a change of a pet changes them too. An engine without a pet has its logo
(.github/assets/engines), all of them on one and the same rounded square. All of it is one DEFLATE stream (pod_inflate).
--round makes the round dial's (harness-device, main/chief/pod/live_art.{c,h}): the same figures, smaller, and the keys of round_keys.py.
--check writes nothing and fails where the committed files are stale. The figures are cut with this computer's own
rounding, so a colour of theirs may be off by one of 255 there, and what they hide by one of 127.
"""
import os
import re
import subprocess
import sys
import tempfile
import zlib
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter

import round_keys

root = Path(__file__).resolve().parents[1]
ROUND_DIAL = '--round' in sys.argv
OUT = root.parents[1] / 'harness-device/firmware/main/chief/pod/live_art' if ROUND_DIAL else root / 'main/pod/live_art'
SIZE = 116 / 144 if ROUND_DIAL else 1   # of a figure, beside the Pro's
TILES = ('half', 'down', 'ring-down', 'green-half', 'green-down', 'green-low', 'green')
OUTLINE = ((0, 50), (3, 42), (6, 38), (12, 32), (18, 26), (24, 24), (30, 21), (36, 18), (42, 16), (48, 13), (54, 11), (60, 9), (80, 8), (120, 7), (195, 7), (198, 9), (201, 11), (204, 14), (207, 19), (210, 26))   # from the side of its place to a key, by its rows
SHADOW = (5, 3, .5)           # of a figure on its cap: how far down, how soft, and how much of the light it takes
SHINES = .9                   # of a figure's light, in live_figures.c, which is for glass: a cap has none before it
GRAIN = (0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5)   # pod_key.c's
NIGHT = (.02, .03, .05)       # what the ring's own picture has where no light is


def lin(v):
    v = min(max(v, 0), 1)
    return v / 12.92 if v <= .04045 else ((v + .055) / 1.055) ** 2.4


def srgb(v):
    return 12.92 * v if v <= .0031308 else 1.055 * v ** (1 / 2.4) - .055


def picture(name):
    im = Image.open(root / f'assets/live/{name}.png').convert('RGB')
    px = im.tobytes()
    out = bytearray()
    for i in range(0, len(px), 3):
        out += ((px[i] >> 3) << 11 | (px[i + 1] >> 2) << 5 | px[i + 2] >> 3).to_bytes(2, 'little')
    return im.size, bytes(out)


def figures():
    """[(engine, works, step_ms, nods, [step's picture], [(x, y, w, h, points)])], each picture kept once."""
    with tempfile.TemporaryDirectory() as tmp:
        tmp = Path(tmp)
        subprocess.run([sys.executable, root / 'scripts/gen_fonts.py', '--font', root / 'fonts/LiberationSans-Regular.ttf', '--out', tmp / 'pro_fonts.c'], check=True)
        pod = [p for p in sorted((root / 'main/pod').glob('*.c')) if p.stem not in ('pod_key', 'live_art')]
        sources = [root / 'scripts/live_figures.c', *pod, root / 'main/display/pro_canvas.c', root / 'main/display/terminal.c', tmp / 'pro_fonts.c']
        subprocess.run([*os.environ.get('CC', 'cc').split(), '-std=c11', '-D_DEFAULT_SOURCE', '-O2', f'-I{root}/main', f'-I{root}/main/display', '-o', tmp / 'cut', *sources, '-lm'], check=True)
        said = subprocess.run([tmp / 'cut', tmp / 'points', str(SIZE)], check=True, capture_output=True, text=True).stdout
        points, at, sets = (tmp / 'points').read_bytes(), 0, {}
    for row in said.splitlines():
        engine, *rest = row.split()
        works, _, step_ms, _, nods, x, y, w, h = map(int, rest)
        got = (x, y, w, h, points[at:at + 4 * w * h])
        at += 4 * w * h
        steps, kept = sets.setdefault((engine, works, step_ms, nods), ([], []))
        if got not in kept:
            kept.append(got)
        steps.append(kept.index(got))
    assert at == len(points)
    return [(*key, *value) for key, value in sets.items()]


SIDE, ROUND, FEET = (round(n * SIZE) for n in (72, 18, 10))   # of a mark's square, its corners, and how far under the middle of the face it stands
GROUND = (42, 44, 50)             # of that square. What is black in a logo is this: on black glass it would not be seen
# Engines without a pet, and how much of the square their logo takes. No square is a bright one: that would call as a green key does.
MARKS = {'agy': .66, 'amp': 1, 'commandcode': 1, 'copilot': 1, 'cursor': .64, 'devin': 1, 'grok': 1, 'hermes': 1, 'kilo': .84, 'opencode': .62, 'pi': 1, '': 1}
INVERTED = {'devin': (245, 245, 245), 'kilo': (248, 246, 118)}   # black on a bright square: the black of it is the mark, in this colour


def logo(engine):
    """(side, rows of (r, g, b, a)): the engine's logo without the ground it brings along, cut square around what is on it."""
    im = Image.open(root.parents[2] / f'.github/assets/engines/{engine}.png').convert('RGBA')
    box = im.getchannel('A').getbbox()
    if engine == 'kilo':          # nor its black frame
        bright = [x for x in range(im.width) if im.getpixel((x, im.height // 2))[0] > 200]
        box = (bright[0], bright[0], bright[-1] + 1, bright[-1] + 1)
    if engine in INVERTED:
        black = im.convert('L').point(lambda v: max(225 - v, 0) * 255 // 225)
        im = Image.merge('RGBA', [Image.new('L', im.size, c) for c in INVERTED[engine]] + [black])
    if engine == 'hermes':        # the white around her, and its edge
        box = (box[0] + 8, box[1] + 8, box[2] - 8, box[3] - 8)
        im.paste(im.crop(box), box)
        for x, y in ((x, y) for x in range(box[0], box[2], 4) for y in (box[1], box[3] - 1)):
            if min(im.getpixel((x, y))) > 200:
                ImageDraw.floodfill(im, (x, y), (0, 0, 0, 0), thresh=300)
    side = max(box[2] - box[0], box[3] - box[1])
    out = Image.new('RGBA', (side, side), (0, 0, 0, 0))
    out.paste(im.crop(box), ((side - box[2] + box[0]) // 2, (side - box[3] + box[1]) // 2))
    px = out.tobytes()
    return side, [tuple(px[i:i + 4]) for i in range(0, len(px), 4)]


def prompt(u, v):
    """Whether (u, v) of a square of 1 is on the mark of an engine that nobody knows, >_."""
    for x0, y0, x1, y1 in ((.27, .33, .45, .5), (.45, .5, .27, .67), (.52, .68, .73, .68)):
        t = min(max(((u - x0) * (x1 - x0) + (v - y0) * (y1 - y0)) / ((x1 - x0) ** 2 + (y1 - y0) ** 2), 0), 1)
        if (u - x0 - t * (x1 - x0)) ** 2 + (v - y0 - t * (y1 - y0)) ** 2 < .035 ** 2:
            return True
    return False


def marks():
    """As figures() says them: one picture each, the mean of what each of its points covers, as light. It nods as its agent works."""
    steps, out = 6, []
    places = [(i + .5) / (SIDE * steps) for i in range(SIDE * steps)]
    corner = [max(abs(u - .5) * SIDE - SIDE / 2 + ROUND, 0) for u in places]
    light = [lin(i / 255) for i in range(256)]
    for engine, much in MARKS.items():
        side, art = logo(engine) if engine else (0, None)
        at = [int(((u - .5) / much + .5) * side) if abs(u - .5) < much / 2 else -1 for u in places]
        sums = [[0, 0, 0, 0] for _ in range(SIDE * SIDE)]
        for j, v in enumerate(places):
            for i, u in enumerate(places):
                if corner[i] ** 2 + corner[j] ** 2 >= ROUND ** 2:
                    continue
                c = GROUND
                if not engine:
                    c = (170, 176, 186) if .2 < u < .8 and .25 < v < .75 and prompt(u, v) else c
                elif at[i] >= 0 and at[j] >= 0:
                    r, g, b, k = art[at[j] * side + at[i]]
                    c = tuple((max(p, q) * k + q * (255 - k)) // 255 for p, q in zip((r, g, b), GROUND))
                into = sums[j // steps * SIDE + i // steps]
                for n in range(3):
                    into[n] += light[c[n]]
                into[3] += 1
        n = steps * steps
        points = b''.join(bytes((*(round(255 * srgb(.9 * c / n)) for c in s[:3]), round(127 * s[3] / n) * 2)) for s in sums)
        picture = (-SIDE // 2, FEET - SIDE, SIDE, SIDE, points)
        out += [(engine, 0, 0, True, [0], [picture]), (engine, 1, 1000, True, [0], [picture])]
    return out


def stands(x, y, w, h, points):
    """A figure on a cap: all of its light, and its shadow, which is black and lets some of the cap through."""
    down, soft, much = SHADOW
    side, up, low = 2 * soft, max(2 * soft - down, 0), 2 * soft + down
    W, H = w + 2 * side, h + up + low
    cover = bytearray(W * H)
    for j in range(h):
        for i in range(w):
            cover[(j + up) * W + i + side] = points[4 * (j * w + i) + 3] & 254
    shade = Image.new('L', (W, H))
    shade.paste(Image.frombytes('L', (W, H), bytes(cover)), (0, down))
    shade = shade.filter(ImageFilter.GaussianBlur(soft)).tobytes()
    out = bytearray()
    for j in range(H):
        for i in range(W):
            at, k = 4 * ((j - up) * w + i - side), cover[j * W + i] / 254
            colour = points[at:at + 3] if up <= j < up + h and side <= i < side + w else (0, 0, 0)
            out += bytes(min(round(255 * srgb(lin(c / 255) / SHINES)), 255) for c in colour)
            shadow = max(shade[j * W + i] / 254 - .06, 0) / .94   # its last breath is not seen, and costs as much as all of it
            out.append(round(127 * (k + (1 - k) * much * shadow)) * 2)
    return x - side, y - up, W, H, bytes(out)


def table(kind, name, values, wide=16):
    rows = [','.join(map(str, values[i:i + wide])) for i in range(0, len(values), wide)]
    return f'const {kind} {name} = {{\n' + ',\n'.join(rows) + '};\n'


STRUCT = '''enum { LIVE_TILE_W = 232, LIVE_TILE_H = 210 };
typedef uint16_t live_tile_t[LIVE_TILE_W * LIVE_TILE_H];   // a key and the plate around it: its whole place
typedef struct {
    uint16_t plate[720 * 720];      // with nine ivory keys, at rest
    live_tile_t half, down, ring;   // ivory. ring: down, and light around its foot
    live_tile_t lit_half, lit_down; // green, its lamp full
    live_tile_t out, lit;           // green, at rest: its lamp low, and full
'''


def keys():
    """(their pictures, the part of live_art_t that says them)"""
    if ROUND_DIAL:
        return round_keys.art(lin, srgb, GRAIN), round_keys.STRUCT
    (w, h), art = picture('plate')
    assert (w, h) == (720, 720)
    for name in TILES:
        tile, px = picture(name)
        assert tile == (232, 210)
        art += px
    return art, STRUCT


def generate():
    art, struct = keys()
    pictures, rows, loops, words = [], [], [], bytearray()
    for engine, works, step_ms, nods, steps, kept in figures() + marks():
        first = len(pictures)
        if works and engine in MARKS:     # at rest and at work it is one
            rows.append(f'    {{"{engine}",{rests},{rests},{len(steps)},{step_ms},true,{len(loops)}}},\n')
            loops += steps
            continue
        for x, y, fw, fh, points in kept:
            if ROUND_DIAL:
                round_keys.fits(x, y, fw, fh)
                points = round_keys.trimmed(fw, fh, points)
            else:
                x, y, fw, fh, points = stands(x, y, fw, fh, points)
            pictures.append(f'{{{x},{y},{fw},{fh},{len(words) // 4}}}')
            words += points
        if works:
            rows.append(f'    {{"{engine}",{rests},{first},{len(steps)},{step_ms},{"true" if nods else "false"},{len(loops)}}},\n')
            loops += steps
        else:
            rests = first
    size = len(art) + len(words)
    pack = zlib.compressobj(9, zlib.DEFLATED, -15, 9)
    packed = pack.compress(art + bytes(words)) + pack.flush()
    s16 = lambda v: round(65535 * v)
    grains = [(g + .5) / 16 for g in GRAIN]
    points_said = ('the light that comes through the glass, and how much of the lamp behind it it hides. The lowest bit of that: a dark edge, which hides half of it.' if ROUND_DIAL
                   else 'their light, and how much of the cap they hide. Where there is no light it is their shadow.')
    rows_said = ' A picture has a word for each of its rows first: from | to << 8 | where that lies << 16.' if ROUND_DIAL else ''
    edge = [round(3 + next(a[1] + (b[1] - a[1]) * (y - a[0]) / (b[0] - a[0]) for a, b in zip(OUTLINE, OUTLINE[1:]) if y < b[0])) for y in range(210)]
    edge_said = '' if ROUND_DIAL else 'extern const uint8_t live_edge[LIVE_TILE_H];   // from the side of a tile to its key, by its rows\n'
    header = f'''#pragma once
// Generated by scripts/gen_live_art.py. Do not edit.
#include <stdbool.h>
#include <stdint.h>

enum {{ LIVE_ART_BYTES = {size}, LIVE_ART_PACKED = {len(packed)}, LIVE_FIGURES = {len(rows)}, LIVE_STEPS = {len(loops)} }};
extern const uint8_t live_art[LIVE_ART_PACKED];   // DEFLATE: live_art_t, whole
{struct}    // The figures, 0xAABBGGRR: {points_said}{rows_said}
    uint32_t points[{len(words) // 4}];
}} live_art_t;
_Static_assert(sizeof(live_art_t) == LIVE_ART_BYTES, "live_art_t");

typedef struct {{ int8_t x, y; uint8_t w, h; uint32_t at; }} live_picture_t;   // its corner from the middle of the key's face
extern const live_picture_t live_picture[{len(pictures)}];
typedef struct {{ const char *engine; uint8_t rests, works, steps; uint16_t step_ms; bool nods; uint16_t loop; }} live_figure_t;   // rests, works: its first pictures
extern const live_figure_t live_figure[LIVE_FIGURES];
extern const uint8_t live_loop[LIVE_STEPS];   // of a figure at work, from .loop on: which of its pictures a step shows

// What is seen as the light that it is, 0 .. 65535, and back. A point of the glass by its place in the grain (y & 3) * 4 + (x & 3), which so stays as it was where nothing is added.
extern const uint16_t live_light[256], live_light5[16][32], live_light6[16][64], live_seen[4096];
extern const uint16_t live_glow[3][64];       // the ring's picture without its night: red, green, blue
{edge_said}'''
    source = ''.join([
        '// Generated by scripts/gen_live_art.py. Do not edit.\n#include "pod/live_art.h"\n',
        table('uint8_t', 'live_art[LIVE_ART_PACKED]', packed, 96),
        f'const live_picture_t live_picture[{len(pictures)}] = {{\n' + ',\n'.join(','.join(pictures[i:i + 8]) for i in range(0, len(pictures), 8)) + '};\n',
        'const live_figure_t live_figure[LIVE_FIGURES] = {\n' + ''.join(rows) + '};\n',
        table('uint8_t', 'live_loop[LIVE_STEPS]', loops, 48),
        table('uint16_t', 'live_light[256]', [s16(lin(i / 255)) for i in range(256)]),
        'const uint16_t live_light5[16][32] = {\n' + ',\n'.join('{' + ','.join(str(s16(lin((i + .5 - g) / 31))) for i in range(32)) + '}' for g in grains) + '};\n',
        'const uint16_t live_light6[16][64] = {\n' + ',\n'.join('{' + ','.join(str(s16(lin((i + .5 - g) / 63))) for i in range(64)) + '}' for g in grains) + '};\n',
        table('uint16_t', 'live_seen[4096]', [s16(srgb((i + .5) / 4096)) if i else 0 for i in range(4096)]),
        'const uint16_t live_glow[3][64] = {\n' + ',\n'.join('{' + ','.join(str(s16(lin(i / most - night)) if i <= most else 0) for i in range(64)) + '}'
                                                             for most, night in zip((31, 63, 31), NIGHT)) + '};\n',
        '' if ROUND_DIAL else table('uint8_t', 'live_edge[LIVE_TILE_H]', edge, 40)])
    return header, source


PICTURE = re.compile(r'\{(-?\d+),(-?\d+),(\d+),(\d+),(\d+)\}')   # live_picture's


def whole(source, art, keys_size):
    """The round dial's art with its figures untrimmed: a point that rounds to nothing on one computer alone moves the end of its row."""
    out = art[:keys_size]
    for _, _, w, h, at in (map(int, m) for m in PICTURE.findall(source)):
        out += round_keys.whole(w, h, art[keys_size + 4 * at:])
    return out


def stale(header, source):
    """What is committed against what would be written; a figure's points but for the rounding."""
    try:
        was = (OUT.with_suffix('.h').read_text(), OUT.with_suffix('.c').read_text())
    except OSError:
        return True
    packed = re.compile(r'live_art\[LIVE_ART_PACKED\] = \{(.*?)\}', re.S)
    size = re.compile(r'LIVE_ART_PACKED = \d+' + r'|LIVE_ART_BYTES = \d+|points\[\d+\]' * ROUND_DIAL)
    place = (lambda s: PICTURE.sub(r'{\1,\2,\3,\4}', s)) if ROUND_DIAL else str
    if size.sub('', was[0]) != size.sub('', header) or place(packed.sub('', was[1])) != place(packed.sub('', source)):
        return True
    a, b = (zlib.decompress(bytes(map(int, packed.search(s).group(1).split(','))), -15) for s in (was[1], source))
    art = len(keys()[0])
    if ROUND_DIAL:
        a, b = (whole(s, px, art) for s, px in ((was[1], a), (source, b)))
    return a[:art] != b[:art] or any(abs(p - q) > (3 if i % 4 == 3 else 1) for i, (p, q) in enumerate(zip(a[art:], b[art:])) if p != q)


def main():
    header, source = generate()
    if '--check' in sys.argv:
        sys.exit(f'{OUT}.c is stale: run scripts/gen_live_art.py' + ' --round' * ROUND_DIAL if stale(header, source) else 0)
    OUT.with_suffix('.h').write_text(header)
    OUT.with_suffix('.c').write_text(source)
    print(re.search(r'enum \{ (LIVE_ART_BYTES.*?) \}', header).group(1))


if __name__ == '__main__':
    main()

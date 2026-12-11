#!/usr/bin/env python3
"""The pets on the Focus agent screen: pixel art that stands in for an engine's static mark.

    python3 devices/harness-device/firmware/scripts/gen_pets.py          # write
    python3 devices/harness-device/firmware/scripts/gen_pets.py --check  # fail if stale

Claude Code: Clawd, drawn at the glass's 1 px with anti-aliased edges (assets/pets/claude, exported by
mockup/clawd_v3.py; the look is mockup/clawd-v3.html): the small pet is the rest loop (24 steps of 120 ms, cell
frames like Muse's), three scenes — working 26 steps of 55 ms, listening 56 of 60 (its sound arcs drawn by
focus.c), sending 40 of 60 — each a few body poses moved by a per-step dy, and a props sprite.
Every pet's alert is the same blue bell bubble over its working scene (ALERT_BUBBLES).
Codex: its small pet is the robot pack's idle, review and waiting loops drawn at 2x (mockup/codex-rest.html), and
its three scenes come from the same pack (assets/pets/codex; mockup/codex_options.py W2 / L1 / S2):
the pack's 192 x 208 robot frames at one byte per pixel (cell 1) and, listening and sending, an overlay sprite (the
equalizer bubble, the paper plane) drawn after them: 28 steps of 120 ms, 15 steps of 80 ms for each mic level
0..4, and 15 steps of 140 ms. The listening bubble is stored once, empty; its three bars are not stored at all:
the scene's ht_pet_bars_t (x, centre y, size, fills, 1200 ms sine and phase step from the BAR_* constants) lets
focus.c draw them as rounded boxes at the scene clock, so they move continuously (the old 61 overlay images,
one per level and 80 ms step, cost 197 KB).
Muse Code: Jolly, Meta Muse's mascot, cut from Meta's own render and from Meta's waving clip
(assets/pets/muse, exported by mockup/muse_jolly.py; the look is mockup/muse-jolly.html). The small pet is
eighteen frames of the waving clip cropped to their ink box (two waves, then the arm down and
up: MUSE_REST_SEQ), one 18-step loop for all four states, stored like the scenes
(palette-indexed cell frames at cell 1, <= 255 colours, index 0 transparent: a third of the RGB565 + alpha8
bytes) and drawn with ht_cell_sprite. Its three scenes are
pack scenes like Codex's, from straight-alpha PNG frames at device scale (cell 1): working (headphones, typing
at the laptop) 8 steps of 140 ms, listening 12 steps of 140 ms for every mic level 0..4, and sending (the clip's
throw of a paper plane, the plane and its swoosh an overlay sprite) 13 steps of 166 ms with the last one held.
The listening frames (L2) carry no sound waves: assets/pets/muse/listen.json describes three arcs on each side of
the head (centre, radii, width, span, colour, period) and the scene's ht_pet_waves_t lets focus.c draw them as ring
arcs at the face clock, so they glide and follow the mic level. Poses that mirror each other (step t and 6 - t) are
pixel-identical PNGs and are stored once; the loop indexes them (12 stored frames, 249 KB, before; 8 now).
Each state (idle, working, done, asking) is a loop of 24 steps, each a frame and a vertical offset in
px, on the Pro daemons' clock. Frames are de-duplicated per pet, so the file holds each pose once and
the loops index it. Writes main/ui/habitat/pets.c: each pet's frames, loops and step_ms, and the
registry ht_pets[] / ht_pet_count (declared in pets.h). Frames use the same encoding as
gen_focus_marks.py: RGB565 in panel order plus alpha8 (0 or 255 only).
Also writes main/ui/habitat/pets_xmas.c: Claude's and Codex's Christmas twins, ht_pets_xmas[] (pets_xmas.h; CHRISTMAS
below). --check covers both files.
"""
import json
import math
import re
import sys
from pathlib import Path

from PIL import Image, ImageChops, ImageColor, ImageDraw

root = Path(__file__).resolve().parents[1]
STEPS = 24

# ---- Codex: the small pet, from the owner's robot pack (owner, 2026-10-06: the 14 x 14 grid stair-stepped) ----
# The pack's idle (it blinks), review (a happy hop: done) and waiting (hand on chin: asking) loops, assets/pets/codex,
# cropped to one box for all three, drawn once at 2x (112 px tall) and shown at 1x, 1.5x, 1.75x or 2x by
# ht_cell_sprite_zoom (mockup/codex-rest.html). Each state is 24 steps over the pack's own loop and frame times.
CODEX = root / 'assets/pets/codex'
CODEX_H2X = 112
CODEX_LOOPS = {'idle': (280, 110, 110, 140, 140, 320), 'review': (150, 150, 150, 150, 150, 280),
               'waiting': (150, 150, 150, 150, 150, 260)}
CODEX_STATE_LOOPS = ('idle', 'idle', 'review', 'waiting')            # idle, working, done, asking


def codex_pet_states():
    names = list(CODEX_LOOPS)
    raw = [Image.open(CODEX / st / f'{k:02d}.png').convert('RGBA') for st in names for k in range(6)]
    box = union_box(raw)
    images = []
    for f in raw:
        f = f.crop(box)
        f = f.resize((round(f.width * CODEX_H2X / f.height), CODEX_H2X), Image.LANCZOS)
        a = f.getchannel('A').point(lambda v: 255 if v >= 128 else 0)
        im = Image.alpha_composite(Image.new('RGBA', f.size, (0, 0, 0, 255)), f)
        im.putalpha(a)
        images.append(im)
    states, step_ms = [], []
    for st in CODEX_STATE_LOOPS:
        times = CODEX_LOOPS[st]
        each = round(sum(times) / STEPS)
        loop = []
        for i in range(STEPS):
            t, k = i * each, 0
            while k < 5 and t >= sum(times[:k + 1]):
                k += 1
            loop.append(({'i': names.index(st) * 6 + k}, 0))
        states.append(lambda loop=loop: loop)
        step_ms.append(each)
    return tuple(states), images, tuple(step_ms)


def codex_render(cells):
    return CODEX_IMAGES[cells['i']]


def half_size(size):
    """The 1x size of a 2x drawing, as ht_cell_sprite_zoom draws it at zoom 4."""
    return ((size[0] * 4 + 7) // 8, (size[1] * 4 + 7) // 8)


LEVELS = 5                           # pets.h HT_PET_SCENE_LEVELS (a _Static_assert in the output holds them)


# ---- Codex's scenes: the owner's robot pack (assets/pets/codex, 192 x 208 RGBA frames) ----
# Working = the pack's "running" laptop loop, no bubble (owner, 2026-10-07: the notice bell takes its place),
# listening = the wave-only keyframes + a bubble of three bars that follow the mic level (L1, encode.py of
# the pack), sending = the "waving" loop + a paper plane leaving the hand (S2). The robot frames are
# composited over black and quantised per scene (index 0 transparent, cell = 1); the moving bubble or
# plane is a second small sprite, the scene's overlay, drawn after the scene (pets.h ht_pet_overlay_t).
PACK = root / 'assets/pets/codex'
CW, CH = 300, 260                    # the mockup's scene canvas, centred on the glass; the robot sits at RX, RY
RX, RY = (CW - 192) // 2, (CH - 208) // 2 + 6
CX_FILL, CX_LINE, CX_BAR, CX_BAR_HI = '#172d63', '#bceeff', '#74d7ff', '#b6f6ff'
# per scene: pack frames, robot frame per step, step_ms, home-face placement bias (focus.c: working +4, listening -6)
XWORK_STEPS = ([0, 1, 2, 3, 4, 5, 5]) * 4          # running: 120 ms frames, the last one 220 ms = two steps
XWORK_MS, XLISTEN_MS, XSEND_MS = 120, 80, 140
XLISTEN_FRAMES = [0, 0, 0, 0, 0, 1, 1, 2, 2, 1, 1, 3, 3, 3, 3]   # encode.py's keyframes, 60-90 ms rounded to 80
XSEND_STEPS = ([0, 1, 2, 3, 3]) * 3                 # waving: 140 ms frames, the last one 280 ms


def pack_frames(folder, n):
    return [Image.open(PACK / folder / f'{i:02d}.png').convert('RGBA') for i in range(n)]


def canvas():
    return Image.new('RGBA', (CW, CH), (0, 0, 0, 0))


# The listening bubble's three bars are NOT stored: focus.c draws them as rounded boxes (ht_pet_bars_t), from
# these constants (x from the robot canvas's RX, centre y from RY; PIL's rounded_rectangle x0..x0 + 7 is 8 px of ink).
BAR_X = (184, 195, 206)
BAR_W = 7
BAR_CY = 61
BAR_RADIUS = 3
BAR_MIN, BAR_SWING = 9, 19
BAR_PERIOD_MS, BAR_PHASE = 1200, 1.2


def listen_bubble():
    """The listening bubble without its bars (they are drawn in code, see BAR_*)."""
    im = canvas()
    d = ImageDraw.Draw(im)
    d.rounded_rectangle((RX + 171, RY + 37, RX + 226, RY + 85), radius=9, fill=CX_FILL, outline=CX_LINE, width=2)
    d.polygon([(RX + 177, RY + 83), (RX + 168, RY + 91), (RX + 184, RY + 85)], fill=CX_FILL)
    d.line([(RX + 177, RY + 85), (RX + 168, RY + 91), (RX + 180, RY + 86)], fill=CX_LINE, width=2)
    return im


def send_overlay(step, steps):
    """A paper plane leaving the waving hand, up and right, shrinking, with a dotted trail; gone at the end."""
    im = canvas()
    d = ImageDraw.Draw(im)
    t = step / (steps - 1)
    x = RX + 40 - t * 30 + t * t * 230
    y = RY + 70 - t * 95
    s = 1.0 - 0.3 * t
    pts = [(x, y + 10 * s), (x + 30 * s, y), (x + 12 * s, y + 18 * s)]
    if t < 0.95:
        d.polygon(pts, fill=CX_BAR_HI, outline=CX_LINE)
        d.polygon([(x + 12 * s, y + 18 * s), (x + 30 * s, y), (x + 15 * s, y + 11 * s)], fill=CX_BAR)
        for k in range(1, 5):
            tx, ty = x - k * 9 + k * k * 1.5, y + 12 + k * 7
            if k % 2:
                d.ellipse((tx - 2, ty - 2, tx + 2, ty + 2), fill=CX_BAR)
    return im


def quantise_robot(frames, box):
    """The robot frames over black, cropped to `box`, one <= 255 colour palette for the scene: per frame
    a grid of palette indices (1..) with 0 for what is transparent or pure black (the ground is black)."""
    black = Image.new('RGBA', frames[0].size, (0, 0, 0, 255))
    flat = [Image.alpha_composite(black, f).convert('RGB').crop(box) for f in frames]
    strip = Image.new('RGB', (flat[0].width * len(flat), flat[0].height))
    for i, f in enumerate(flat):
        strip.paste(f, (i * f.width, 0))
    pal = strip.quantize(colors=255, method=Image.Quantize.MEDIANCUT)
    rgb = pal.getpalette()
    grids, used = [], {}
    for f, src in zip(flat, frames):
        q = f.quantize(palette=pal, dither=Image.Dither.NONE)
        alpha = src.crop(box).getchannel('A')
        grid = []
        for qv, a, px in zip(q.get_flattened_data(), alpha.get_flattened_data(), f.get_flattened_data()):
            if not a or px == (0, 0, 0):
                grid.append(0)
                continue
            used.setdefault(qv, len(used) + 1)
            grid.append(used[qv])
        grids.append(grid)
    palette = [(0, 0, 0)] + [tuple(rgb[3 * k:3 * k + 3]) for k in sorted(used, key=used.get)]
    assert len(palette) <= 256
    return grids, palette


def exact_overlay(images):
    """Overlay images (no anti-aliasing, so a handful of colours): per image its bbox crop as a grid of
    palette indices and its (x, y) on the canvas; one shared palette, a 1 x 1 transparent cell for none."""
    colours = {}
    for im in images:
        for r, g, b, a in im.get_flattened_data():
            if a:
                colours.setdefault((r, g, b), len(colours) + 1)
    assert len(colours) < 256
    out = []
    for im in images:
        box = im.getchannel('A').getbbox()
        if not box:
            out.append((1, 1, [0], (0, 0)))
            continue
        crop = im.crop(box)
        assert all(a in (0, 255) for *_, a in crop.get_flattened_data())
        out.append((crop.width, crop.height, [colours[(r, g, b)] if a else 0 for r, g, b, a in crop.get_flattened_data()],
                    (box[0], box[1])))
    return out, [(0, 0, 0)] + list(colours)


def mascot_centred(w, h, bias):
    """The working scene's offset that puts its frames' box — the mascot alone: props and bubbles are the overlay,
    which keeps its place from it — on the glass's centre (233, 233), for every engine (design 2026-10-06,
    focus-project.html "Working": "mascot centred at (233,233)")."""
    return (233 - w // 2) - (466 - w) // 2, (233 - h // 2) - (233 - h // 2 + bias)


def pack_rows(cols, rows, grid):
    """A frame's cells packed (terminal.h ht_cell_frame_t): per row, (skip, count) byte pairs each followed by `count`
    indices, until the row's cols are covered; and each row's start. Transparent runs cost two bytes, not their
    length (owner, 2026-10-06). A frame wider than 255 (the builder's widest props, 259) splits a longer run into
    pairs of at most 255."""
    assert cols <= 480    # terminal.h HT_CELL_COLS_MAX
    out, at = [], []
    for r in range(rows):
        at.append(len(out))
        row, x = grid[r * cols:(r + 1) * cols], 0
        while x < cols:
            skip = 0
            while x < cols and not row[x] and skip < 255:
                skip += 1; x += 1
            run = []
            while x < cols and row[x] and len(run) < 255:
                run.append(row[x]); x += 1
            out += [skip, len(run)] + run
    assert len(out) < 65536
    return out, at


def cell_frames(prefix, items, palette_name, cell=1):
    """C definitions of de-duplicated cell frames, packed (pack_rows) when that is smaller; returns (code, index per
    item, count, bytes)."""
    code, seen, refs, order, nbytes = [], {}, [], [], 0
    for item in items:
        cols, rows, grid = item[:3]
        c = item[3] if len(item) > 3 else cell
        key = (cols, rows, c, tuple(grid))
        if key not in seen:
            seen[key] = n = len(refs)
            packed, at = pack_rows(cols, rows, grid)
            if len(packed) + 2 * rows < cols * rows:
                code.append(f'static const uint8_t {prefix}_c{n}[{len(packed)}] = {{' + ','.join(map(str, packed)) + '};\n')
                code.append(f'static const uint16_t {prefix}_r{n}[{rows}] = {{' + ','.join(map(str, at)) + '};\n')
                refs.append(f'{{{cols},{rows},{c},{palette_name},{prefix}_c{n},{prefix}_r{n}}}')
                nbytes += len(packed) + 2 * rows
            else:
                code.append(f'static const uint8_t {prefix}_c{n}[{cols * rows}] = {{' + ','.join(map(str, grid)) + '};\n')
                refs.append(f'{{{cols},{rows},{c},{palette_name},{prefix}_c{n},NULL}}')
                nbytes += cols * rows
        order.append(seen[key])
    code.append(f'static const ht_cell_frame_t {prefix}_frames[{len(refs)}] = {{' + ','.join(refs) + '};\n')
    return code, order, len(refs), nbytes


def generate_pack_scene(prefix, kind, xmas=False):
    """One Codex scene from the pack: robot frames + overlay (none while working), in the ht_pet_scene_t layout."""
    if kind == 'work':
        frames, seq, step_ms, levels, bias = pack_frames('running', 6), XWORK_STEPS, XWORK_MS, 1, 4
    elif kind == 'listen':
        frames, seq, step_ms, levels, bias = pack_frames('listening', 4), XLISTEN_FRAMES, XLISTEN_MS, LEVELS, -6
    else:
        frames, seq, step_ms, levels, bias = pack_frames('waving', 4), XSEND_STEPS, XSEND_MS, 1, 0
    steps = len(seq)
    # The overlay on the robot canvas, one image per step (none while working).
    if kind == 'listen':
        images = [listen_bubble()]               # one frame: the bars are drawn in code, the loop is all zeros
    elif kind == 'send':
        images = [send_overlay(s, steps) for s in range(steps)]
    else:
        images = []
    ink = [f.getchannel('A').getbbox() for f in frames]
    box = (min(b[0] for b in ink), min(b[1] for b in ink), max(b[2] for b in ink), max(b[3] for b in ink))
    w, h = box[2] - box[0], box[3] - box[1]
    if xmas:
        today = (w, h)
        dressed, pad = xmas_dress('codex', kind, [f.crop(box) for f in frames])
        box = (box[0] - pad[0], box[1] - pad[1], box[2] + pad[2], box[3] + pad[3])
        w, h = box[2] - box[0], box[3] - box[1]
        clear = set().union(*(x_ink(im, -RX - box[0], -RY - box[1]) for im in images))
        xmas_snow(dressed, 'codex', kind, steps * step_ms, clear=clear)
    assert w < 256 and h < 256
    grids, palette = quantise_pieces(dressed, XMAS_COLOURS) if xmas else quantise_robot(frames, box)
    out = [f'static const uint16_t {prefix}_pal[{len(palette)}] = {{' + ','.join(str(0 if k == 0 else rgb565_panel(c)) for k, c in enumerate(palette)) + '};\n']
    code, order, n, nbytes = cell_frames(prefix, [(w, h, g) for g in grids], f'{prefix}_pal')
    out += code
    robot_step = [i for _ in range(levels) for i in seq]
    loop = [order[i] for i in robot_step]
    out.append(f'static const uint8_t {prefix}_loop[{len(loop)}] = {{' + ','.join(map(str, loop)) + '};\n')
    out.append(f'_Static_assert(sizeof {prefix}_loop == {steps} * {"HT_PET_SCENE_LEVELS" if levels > 1 else 1}, "{prefix}: steps x levels");\n')
    # The overlay, one image per (level, step) like the loop.
    x0, y0 = (466 - CW) // 2 + RX + box[0], (466 - CH) // 2 + RY + box[1]
    if kind == 'work':
        dx, dy = xmas_moved(mascot_centred(*today, bias), today, (w, h), pad) if xmas else mascot_centred(w, h, bias)
        out.append(f'static const ht_pet_scene_t {prefix} = {{{w},{h},{prefix}_frames,{prefix}_loop,{steps},{step_ms},NULL,{dx},{dy},NULL,NULL,NULL,NULL,NULL}};\n')
        return out, n, nbytes + len(palette) * 2
    shapes, opal = exact_overlay(images)
    ov = prefix + '_ov'
    out.append(f'static const uint16_t {ov}_pal[{len(opal)}] = {{' + ','.join(str(0 if k == 0 else rgb565_panel(c)) for k, c in enumerate(opal)) + '};\n')
    code, oorder, on, obytes = cell_frames(ov, [(c, r, g) for c, r, g, _ in shapes], f'{ov}_pal')
    out += code
    if kind == 'listen':                             # one bubble for every (level, step)
        oorder = oorder * (levels * steps)
        shapes = shapes * (levels * steps)
    out.append(f'static const uint8_t {ov}_loop[{len(oorder)}] = {{' + ','.join(map(str, oorder)) + '};\n')
    # at: where each step's frame sits from the scene's origin (the robot's ink box), in px.
    at = [(x - RX - box[0], y - RY - box[1]) if (x or y) else (0, 0) for *_, (x, y) in shapes]
    out.append(f'static const int16_t {ov}_at[{len(at)}][2] = {{' + ','.join(f'{{{x},{y}}}' for x, y in at) + '};\n')
    out.append(f'static const ht_pet_overlay_t {ov} = {{{ov}_frames,{ov}_loop,{ov}_at}};\n')
    # The sprite's home-face place is the mockup's: the robot at (RX, RY) in the canvas centred on the glass.
    dx, dy = x0 - (466 - w) // 2, y0 - (233 - h // 2 + bias)
    bars = ',NULL'
    if kind == 'listen':
        # The bars, from the scene's origin (the robot's ink box): x, centre y, 8 px of ink, radius, the swing, fills.
        fills = ','.join(str(rgb565(ImageColor.getrgb(c))) for c in (CX_BAR, CX_BAR_HI, CX_BAR))
        out.append(f'static const ht_pet_bars_t {prefix}_bars = {{{{{",".join(str(x - box[0]) for x in BAR_X)}}},{BAR_CY - box[1]},'
                   f'{BAR_W + 1},{BAR_RADIUS},{BAR_MIN},{BAR_SWING},{{{fills}}},{BAR_PERIOD_MS},{BAR_PHASE}f}};\n')
        bars = f',&{prefix}_bars'
    out.append(f'static const ht_pet_scene_t {prefix} = {{{w},{h},{prefix}_frames,{prefix}_loop,{steps},{step_ms},&{ov},{dx},{dy}{bars},NULL,NULL,NULL,NULL}};\n')
    return out, n + on, nbytes + obytes + (len(palette) + len(opal)) * 2


# ---- Muse Code's Jolly: PNG frames (assets/pets/muse, straight alpha, device scale) ----
MUSE = root / 'assets/pets/muse'
MUSE_SCENES = json.loads((MUSE / 'scenes.json').read_text())
MUSE_FLY = json.loads((MUSE / 'send.json').read_text())
MUSE_WAVES = json.loads((MUSE / 'listen.json').read_text())['waves']
MUSE_REST_MS = MUSE_SCENES['rest']['step_ms']
MUSE_SEND_HOLD = 5        # the sending scene's last step shows this many steps (900 ms asked, 5 x 166 = 830)


def png_frames(pet, folder, alpha_cut=True):
    """The PNGs of a pet's folder, alpha thresholded at 128 (the dial's alpha is 1 bit; the edge colour is
    composited over black by the quantiser, so no halo)."""
    out = []
    for path in sorted((pet / folder).glob('*.png')):
        im = Image.open(path).convert('RGBA')
        if alpha_cut:
            im.putalpha(im.getchannel('A').point(lambda a: 255 if a >= 128 else 0))
        out.append(im)
    return out


def muse_frames(folder, alpha_cut=True):
    return png_frames(MUSE, folder, alpha_cut)


def union_box(frames):
    boxes = [f.getchannel('A').getbbox() for f in frames]
    return (min(b[0] for b in boxes), min(b[1] for b in boxes), max(b[2] for b in boxes), max(b[3] for b in boxes))


def quantise_pieces(pieces, keep=()):
    """Like quantise_robot for images of different sizes (already cropped): per image a grid of palette
    indices (1..) and 0 where it is transparent or pure black; one <= 255 colour palette for all. Colours in `keep`
    (the Christmas look's) are entries of their own, exact, and the median cut shares out the rest."""
    black = [Image.alpha_composite(Image.new('RGBA', p.size, (0, 0, 0, 255)), p).convert('RGB') for p in pieces]
    strip = Image.new('RGB', (sum(f.width for f in black), max(f.height for f in black)))
    x = 0
    for f in black:
        strip.paste(f, (x, 0))
        x += f.width
    if keep:
        spx = strip.load()
        for y in range(strip.height):
            for x in range(strip.width):
                if spx[x, y] in keep:
                    spx[x, y] = (0, 0, 0)
    pal = strip.quantize(colors=255 - len(keep), method=Image.Quantize.MEDIANCUT)
    rgb = pal.getpalette()
    grids, used = [], {}
    for f, src in zip(black, pieces):
        q = f.quantize(palette=pal, dither=Image.Dither.NONE)
        grid = []
        for qv, a, px in zip(q.get_flattened_data(), src.getchannel('A').get_flattened_data(), f.get_flattened_data()):
            if not a or px == (0, 0, 0):
                grid.append(0)
                continue
            if px in keep:
                qv = px
            used.setdefault(qv, len(used) + 1)
            grid.append(used[qv])
        grids.append(grid)
    palette = [(0, 0, 0)] + [k if isinstance(k, tuple) else tuple(rgb[3 * k:3 * k + 3]) for k in sorted(used, key=used.get)]
    assert len(palette) <= 256
    return grids, palette


def muse_rest_images():
    """The small pet: the 24 waving frames over black, cropped to their union ink box (RGBA, alpha 0 / 255)."""
    frames = muse_frames('rest2x')
    box = union_box(frames)
    out = []
    for f in frames:
        rgb = Image.alpha_composite(Image.new('RGBA', f.size, (0, 0, 0, 255)), f).convert('RGB')
        im = rgb.convert('RGBA')
        im.putalpha(f.getchannel('A'))
        out.append(im.crop(box))
    return out


# The rest loop: two waves, and on the third the arm goes down and comes back up (owner, 2026-10-06; mockup/
# muse-wave.html "C2"; the 24-frame clip cost 408 KB). The clip's own order, so every step is a neighbour: wave 1
# (18-21), wave 2 (22, 23, 3-5: frames 0-2 left out, where the clip straightens the head and tilts it back), the
# third (6, 7) turning into the way down (11-15) and up again (16, 17), which runs on into 18. 18 steps of 217 ms.
MUSE_REST_SEQ = [18, 19, 20, 21, 22, 23, 3, 4, 5, 6, 7, 11, 12, 13, 14, 15, 16, 17]


def muse_pet_states():
    """One loop (MUSE_REST_SEQ) for idle / working / done / asking; only the frames it shows are stored."""
    ims = muse_rest_images()
    assert len(ims) == 24 and len(MUSE_REST_SEQ) <= STEPS
    loop = [({'i': i}, 0) for i in MUSE_REST_SEQ]
    return (lambda: loop,) * 4, ims


MUSE_STATES, MUSE_IMAGES = muse_pet_states()
MUSE_SIZE = MUSE_IMAGES[0].size


def muse_render(cells):
    return MUSE_IMAGES[cells['i']]


def clip_to_glass(im, gx, gy):
    """The plane's swoosh flies off the left edge: drop the pixels at r >= 229 on the 466 glass (the dial keeps
    all ink inside r 230; the bezel hides them anyway). `gx`, `gy`: where the image's top-left lands on the glass."""
    im = im.copy()
    a = im.getchannel('A')
    px = a.load()
    for y in range(im.height):
        for x in range(im.width):
            if (gx + x - 233) ** 2 + (gy + y - 233) ** 2 >= 229 * 229:
                px[x, y] = 0
    im.putalpha(a)
    return im


def generate_muse_scene(prefix, kind):
    """One Muse scene from its PNG frames: Jolly frames + (sending) the plane overlay, in the ht_pet_scene_t layout."""
    return generate_png_scene(prefix, kind, MUSE, MUSE_SCENES, MUSE_FLY, MUSE_WAVES, MUSE_SEND_HOLD)


def generate_png_scene(prefix, kind, pet, scenes, fly_meta, wave_meta, send_hold):
    """A scene from a pet's PNG frames (Muse's, Fo's): its frames + (sending) the overlay, in the ht_pet_scene_t layout."""
    folder, bias = {'work': ('work', 4), 'listen': ('listen', -6), 'send': ('send/body', 0)}[kind]
    meta = scenes[{'work': 'work', 'listen': 'listen', 'send': 'send'}[kind]]
    frames = png_frames(pet, folder)
    seq = list(range(len(frames)))
    levels = LEVELS if kind == 'listen' else 1
    if kind == 'send':
        seq += [seq[-1]] * (send_hold - 1)
    steps = len(seq)
    box = union_box(frames)
    w, h = box[2] - box[0], box[3] - box[1]
    assert w < 256 and h < 256
    cw, ch = meta['size']
    assert frames[0].size == (cw, ch)
    grids, palette = quantise_pieces([f.crop(box) for f in frames])
    out = [f'static const uint16_t {prefix}_pal[{len(palette)}] = {{' + ','.join(str(0 if k == 0 else rgb565_panel(c)) for k, c in enumerate(palette)) + '};\n']
    code, order, n, nbytes = cell_frames(prefix, [(w, h, g) for g in grids], f'{prefix}_pal')
    out += code
    loop = [order[i] for _ in range(levels) for i in seq]
    out.append(f'static const uint8_t {prefix}_loop[{len(loop)}] = {{' + ','.join(map(str, loop)) + '};\n')
    out.append(f'_Static_assert(sizeof {prefix}_loop == {steps} * {"HT_PET_SCENE_LEVELS" if levels > 1 else 1}, "{prefix}: steps x levels");\n')
    ov_ref, extra, obytes = 'NULL', 0, 0
    if kind == 'send':
        fly = png_frames(pet, 'send/fly')
        assert len(fly_meta) == len(frames)
        pieces, where = [], []
        for item in fly_meta:
            if item.get('empty'):
                pieces.append(None)
                where.append((0, 0))
            else:
                pieces.append(clip_to_glass(fly[item['frame']], meta['centre'][0] - cw // 2 + item['x'],
                                            meta['centre'][1] - ch // 2 + item['y']))
                where.append((item['x'] - box[0], item['y'] - box[1]))
        real = [p for p in pieces if p is not None]
        ogrids, opal = quantise_pieces(real)
        it = iter(ogrids)
        shapes = []
        for p in pieces:
            shapes.append((1, 1, [0]) if p is None else (p.width, p.height, next(it)))
        ov = prefix + '_ov'
        out.append(f'static const uint16_t {ov}_pal[{len(opal)}] = {{' + ','.join(str(0 if k == 0 else rgb565_panel(c)) for k, c in enumerate(opal)) + '};\n')
        code, oorder, on, obytes = cell_frames(ov, shapes, f'{ov}_pal')
        out += code
        oloop = [oorder[i] for i in seq]
        at = [where[i] for i in seq]
        out.append(f'static const uint8_t {ov}_loop[{len(oloop)}] = {{' + ','.join(map(str, oloop)) + '};\n')
        out.append(f'static const int16_t {ov}_at[{len(at)}][2] = {{' + ','.join(f'{{{x},{y}}}' for x, y in at) + '};\n')
        out.append(f'static const ht_pet_overlay_t {ov} = {{{ov}_frames,{ov}_loop,{ov}_at}};\n')
        ov_ref, extra, obytes = '&' + ov, on, obytes + len(opal) * 2
    # The scene's canvas centre lands on the glass at meta['centre']; focus.c centres the ink box (plus `bias`).
    x0 = meta['centre'][0] - cw // 2 + box[0]
    y0 = meta['centre'][1] - ch // 2 + box[1]
    dx, dy = x0 - (466 - w) // 2, y0 - (233 - h // 2 + bias)
    if kind == 'work':
        dx, dy = mascot_centred(w, h, bias)
    waves = 'NULL'
    if kind == 'listen':
        # L2: the sound waves are drawn by the dial (ht_pet_waves_t), from assets/pets/muse/listen.json; the body
        # frames carry none, so poses that mirror each other (step t and 6 - t) are one stored picture.
        wv = wave_meta
        assert 1 <= wv['count'] <= 3        # focus.c: runs 1..6 are the arcs
        out.append(f'static const ht_pet_waves_t {prefix}_waves = {{{round((wv["centre"][0] - box[0]) * 16)},'
                   f'{round((wv["centre"][1] - box[1]) * 16)},{round(wv["r_far"] * 16)},{round(wv["r_near"] * 16)},'
                   f'{round(wv["width"] * 16)},{wv["half_angle_deg"]},{wv["count"]},{{{",".join(map(str, wv["colour"]))}}},'
                   f'{wv["period_ms"]},0}};\n')
        waves = f'&{prefix}_waves'
    out.append(f'static const ht_pet_scene_t {prefix} = {{{w},{h},{prefix}_frames,{prefix}_loop,{steps},{meta["step_ms"]},{ov_ref},{dx},{dy},NULL,{waves},NULL,NULL,NULL}};\n')
    return out, n + extra, nbytes + obytes + len(palette) * 2


# ---- Fo (Wajo): PNG frames (assets/pets/fo, drawn by scripts/fo_pet.py), laid out as Clawd's ----
# Fo is Wajo's little ghost (wajo.ai's `fo-character-working-at-computer`), turned out for the black glass and kept
# as small as Clawd: the small pet is four poses (the hem's two phases, a blink) and the float is each step's dy;
# each scene is a body of one to three poses at body_at, a nod or a bump the step's dy, and a small props sprite per
# step: Fo typing at a laptop with Wajo's W on its lid (a tap's spark), looking up with the dial's waves from its
# head (one picture), riding Wajo's delivery scooter with a parcel (speed lines), and dozing with bubbles drifting up.
FO = root / 'assets/pets/fo'
FO_SCENES = json.loads((FO / 'scenes.json').read_text())
FO_REST_MS = FO_SCENES['rest']['step_ms']


def fo_pet_states():
    """One loop for idle / working / done / asking: rest.json's 24 steps, each a pose and the float as its dy."""
    frames = png_frames(FO, 'rest2x')
    box = union_box(frames)
    ims = []
    for f in frames:
        rgb = Image.alpha_composite(Image.new('RGBA', f.size, (0, 0, 0, 255)), f).convert('RGB').convert('RGBA')
        rgb.putalpha(f.getchannel('A'))
        ims.append(rgb.crop(box))
    steps = json.loads((FO / 'rest.json').read_text())['steps']
    assert len(steps) == STEPS
    loop = [({'i': pose}, dy) for pose, dy in steps]
    return (lambda: loop,) * 4, ims


FO_STATES, FO_IMAGES = fo_pet_states()
FO_SIZE = FO_IMAGES[0].size


def fo_render(cells):
    return FO_IMAGES[cells['i']]


# ---- Claude Code's Clawd: PNG frames (assets/pets/claude, exported by mockup/clawd_v3.py) ----
# Drawn at the glass's 1 px with every edge anti-aliased into opaque colour over black (the dial keeps on/off
# alpha), at 55-65 ms a step. Each scene is a body (a few stored poses; a hop or a nod is the step's dy, not a new
# pose) and per step a props sprite (the pan and food, the letter and the post box's flag) placed
# per px; a scene's `cell2` sprites, if any, are stored at 2 px cells. Listening's sound arcs
# are drawn by focus.c (ht_pet_waves_t, one set at each cup). The small pet is the rest loop, 24 steps.
CLAUDE = root / 'assets/pets/claude'
CLAUDE_SCENES = json.loads((CLAUDE / 'scenes.json').read_text())


def claude_frames(folder):
    return [Image.open(p).convert('RGBA') for p in sorted((CLAUDE / folder).glob('*.png'))]


def half(im):
    """A soft sprite at 2 px cells: box-filtered to half size, colour kept over black, alpha cut at 1/4."""
    w, h = (im.width + 1) // 2, (im.height + 1) // 2
    big = Image.new('RGBA', (w * 2, h * 2), (0, 0, 0, 0))
    big.paste(im, (0, 0))
    small = big.resize((w, h), Image.BOX)
    rgb = Image.alpha_composite(Image.new('RGBA', small.size, (0, 0, 0, 255)), small)
    rgb.putalpha(small.getchannel('A').point(lambda a: 255 if a >= 64 else 0))
    return rgb


def generate_claude_scene(prefix, name, levels, bias, pet=None, scenes=None, xmas=False):
    """A body scene (Clawd's; Fo's, laid out the same): poses at body_at, each step's dy, a props sprite per step."""
    pet, meta = pet or CLAUDE, (scenes or CLAUDE_SCENES)[name]
    bodies = [im for im in png_frames(pet, f'{name}/body', alpha_cut=pet != CLAUDE)]
    props = [im for im in png_frames(pet, f'{name}/props', alpha_cut=pet != CLAUDE)]
    steps = meta['steps']
    soft = set(meta.get('cell2', []))
    pieces = [half(p) if i in soft else p for i, p in enumerate(props)]
    x0, y0 = meta['body_at']
    today = bodies[0].size
    if xmas:
        bodies, pad = xmas_dress('claude', name, bodies)
        x0, y0 = x0 - pad[0], y0 - pad[1]
        # the props at each step from the frame, which that step moves by its dy
        clear = set().union(*(x_ink(pieces[st[1]], st[2] - x0, st[3] - y0 - st[4], 2 if st[1] in soft else 1)
                              for st in steps if st[1] >= 0))
        xmas_snow(bodies, 'claude', name, len(steps) * meta['step_ms'], clear=clear)
    w, h = bodies[0].size
    assert w < 256 and h < 256
    grids, palette = quantise_pieces(bodies, XMAS_COLOURS if xmas else ())
    out = [f'static const uint16_t {prefix}_pal[{len(palette)}] = {{' + ','.join(str(0 if k == 0 else rgb565_panel(c)) for k, c in enumerate(palette)) + '};\n']
    code, order, n, nbytes = cell_frames(prefix, [(w, h, g) for g in grids], f'{prefix}_pal')
    out += code
    loop = [order[st[0]] for _ in range(levels) for st in steps]
    dys = [st[4] for _ in range(levels) for st in steps]
    assert all(-128 <= d < 128 for d in dys)
    out.append(f'static const uint8_t {prefix}_loop[{len(loop)}] = {{' + ','.join(map(str, loop)) + '};\n')
    out.append(f'_Static_assert(sizeof {prefix}_loop == {len(steps)} * {"HT_PET_SCENE_LEVELS" if levels > 1 else 1}, "{prefix}: steps x levels");\n')
    out.append(f'static const int8_t {prefix}_dy[{len(dys)}] = {{' + ','.join(map(str, dys)) + '};\n')
    ov_ref, on, obytes = 'NULL', 0, 0
    if props:
        ogrids, opal = quantise_pieces(pieces)
        shapes = [(p.width, p.height, g, 2 if i in soft else 1) for i, (p, g) in enumerate(zip(pieces, ogrids))]
        shapes.append((1, 1, [0]))                     # "nothing now"
        ov = prefix + '_ov'
        out.append(f'static const uint16_t {ov}_pal[{len(opal)}] = {{' + ','.join(str(0 if k == 0 else rgb565_panel(c)) for k, c in enumerate(opal)) + '};\n')
        ocode, oorder, on, obytes = cell_frames(ov, shapes, f'{ov}_pal')
        out += ocode
        none = oorder[-1]
        oloop = [oorder[st[1]] if st[1] >= 0 else none for _ in range(levels) for st in steps]
        at = [(st[2] - x0, st[3] - y0) if st[1] >= 0 else (0, 0) for _ in range(levels) for st in steps]
        out.append(f'static const uint8_t {ov}_loop[{len(oloop)}] = {{' + ','.join(map(str, oloop)) + '};\n')
        out.append(f'static const int16_t {ov}_at[{len(at)}][2] = {{' + ','.join(f'{{{x},{y}}}' for x, y in at) + '};\n')
        out.append(f'static const ht_pet_overlay_t {ov} = {{{ov}_frames,{ov}_loop,{ov}_at}};\n')
        ov_ref, obytes = '&' + ov, obytes + len(opal) * 2
    dx, dy = x0 - (466 - w) // 2, y0 - (233 - h // 2 + bias)
    if name in ('work', 'build'):      # today's frame centred; a Christmas frame grown by its pompom keeps that place
        dx, dy = xmas_moved(mascot_centred(*today, bias), today, (w, h), pad) if xmas else mascot_centred(w, h, bias)
    waves = 'NULL'
    if 'waves' in meta:
        wv = meta['waves']
        assert 1 <= wv['count'] <= 3        # focus.c: runs 1..6 are the arcs
        out.append(f'static const ht_pet_waves_t {prefix}_waves = {{{round((wv["centre"][0] - x0) * 16)},'
                   f'{round((wv["centre"][1] - y0) * 16)},{round(wv["r_far"] * 16)},{round(wv["r_near"] * 16)},'
                   f'{round(wv["width"] * 16)},{wv["half_angle_deg"]},{wv["count"]},{{{",".join(map(str, wv["colour"]))}}},'
                   f'{wv["period_ms"]},{round(wv["gap"] * 16)}}};\n')
        waves = f'&{prefix}_waves'
    out.append(f'static const ht_pet_scene_t {prefix} = {{{w},{h},{prefix}_frames,{prefix}_loop,{len(steps)},'
               f'{meta["step_ms"]},{ov_ref},{dx},{dy},NULL,{waves},{prefix}_dy,NULL,NULL}};\n')
    return out, n + on, nbytes + obytes + len(palette) * 2 + len(dys)


def claude_pet_states():
    """The small pet: the rest loop (24 steps) for idle / working / done / asking; identical frames stored once."""
    ims = claude_frames('rest2x')
    assert len(ims) == STEPS
    seen, index = {}, []
    for i, im in enumerate(ims):
        index.append(seen.setdefault(im.tobytes(), i))
    loop = [({'i': index[i]}, 0) for i in range(STEPS)]
    return (lambda: loop,) * 4, ims


CLAUDE_STATES, CLAUDE_IMAGES = claude_pet_states()


def claude_render(cells):
    return CLAUDE_IMAGES[cells['i']]


def rgb565(rgb):
    """Native RGB565, what ht_rgb() returns and ht_box() takes (the sprites' palettes are panel order)."""
    r, g, b = rgb
    return ((r & 0xF8) << 8) | ((g & 0xFC) << 3) | (b >> 3)


def rgb565_panel(rgb):
    r, g, b = rgb
    v = ((r & 0xF8) << 8) | ((g & 0xFC) << 3) | (b >> 3)
    return ((v << 8) | (v >> 8)) & 0xFFFF


def emit(name, img):
    w, h = img.size
    px, alpha = [], []
    for r, g, b, a in img.get_flattened_data():
        v = ((r & 0xF8) << 8) | ((g & 0xFC) << 3) | (b >> 3)
        px.append(((v << 8) | (v >> 8)) & 0xFFFF)
        alpha.append(255 if a else 0)
    return (f'static const uint16_t {name}_px[] = {{' + ','.join(map(str, px)) + '};\n'
            f'static const uint8_t {name}_a[] = {{' + ','.join(map(str, alpha)) + '};\n',
            f'{{{w},{h},{name}_px,{name}_a}}')


# engine, prefix, frame size, the four states, renderer, step_ms
CODEX_STATES, CODEX_IMAGES, CODEX_STEP_MS = codex_pet_states()
PETS = (
    ('claude', 'claude', half_size(CLAUDE_IMAGES[0].size), CLAUDE_STATES, claude_render, (CLAUDE_SCENES['rest']['step_ms'],) * 4),
    ('codex', 'codex', half_size(CODEX_IMAGES[0].size), CODEX_STATES, codex_render, CODEX_STEP_MS),
    ('muse', 'muse', half_size(MUSE_SIZE), MUSE_STATES, muse_render, (MUSE_REST_MS,) * 4),
    ('fo', 'fo', half_size(FO_SIZE), FO_STATES, fo_render, (FO_REST_MS,) * 4),
)
# Pets whose small self is palette-indexed cell frames (ht_pet_t.cells) rather than RGB565 + alpha8 (frames).
# Every small pet is cell frames drawn at TWICE its size (1 px cells of a 2x picture), which focus.c shows at 1x, 1.5x, 1.75x or 2x with ht_cell_sprite_zoom: one good drawing, every
# size a clean reduction of it (owner, 2026-10-05). The value is the frames' cell; ht_pet_t.w, h are the 1x size.
CELL_PETS = {'claude': 1, 'codex': 1, 'muse': 1, 'fo': 1}


def generate_pet(prefix, states, draw, size, cells_out=False, cell=1, keep=()):
    frames, index, loops = [], {}, []
    for state in states:
        steps = []
        for cells, dy in state():
            key = tuple(sorted(cells.items()))
            if key not in index:
                index[key] = len(frames)
                frames.append(cells)
            steps.append((index[key], dy))
        loops.append(steps)
    out, refs = [], []
    if cells_out:
        # One palette for the pet's frames; cell_frames de-duplicates again, so the loops follow its order.
        images = [draw(cells) for cells in frames]
        grids, palette = quantise_pieces(images, keep)
        out.append(f'static const uint16_t {prefix}_pal[{len(palette)}] = {{' + ','.join(str(0 if k == 0 else rgb565_panel(c)) for k, c in enumerate(palette)) + '};\n')
        code, order, n, nbytes = cell_frames(prefix, [(im.width, im.height, g) for im, g in zip(images, grids)], f'{prefix}_pal', cell)
        out += code
        rep = [None] * n
        for f, j in enumerate(order):
            if rep[j] is None:
                rep[j] = frames[f]
        return out, n, [[(order[f], dy) for f, dy in steps] for steps in loops], nbytes + len(palette) * 2, rep
    for n, cells in enumerate(frames):
        code, ref = emit(f'{prefix}{n}', draw(cells))
        out.append(code)
        refs.append(ref)
    out.append(f'static const ht_icon_t {prefix}_frames[{len(refs)}] = {{' + ','.join(refs) + '};\n')
    return out, len(refs), loops, len(refs) * size[0] * size[1] * 3, frames


# ---- THE ALERT: a notice arrives while the agent works (owner, 2026-10-05; one bell bubble for every pet,
# 2026-10-07, mockup/alert_count.py "keep the bell, the number beside it") ----
# The working scene plays on and a bubble with a blue bell and room for the count pops up beside the pet: 46 steps
# of 110 ms, nothing for four, popped in over three (a little overshoot), then bobbing while the bell rings in
# bursts; the last step is the bubble at rest, which focus.c holds until the notices are read. The count is not
# stored: focus.c writes it in the bubble, centred on the step's count_at (none while it pops in). The scene has
# no frames of its own (focus.c draws the working scene under it); `at` and count_at are from the working scene's
# origin. Claude's sits left of its hat, clear of the pan; Codex's where its sandbox bubble was.
ALERT_STEPS, ALERT_MS = 46, 110
ABLUE = (0, 111, 255)
ALERT_RING = [0, 16, -16, 12, -12, 7, -7, 0, 0, 0, 0, 0]      # the bell's swing, degrees per step, from step 6
ALERT_POP = 6                                                # steps before the bubble is whole and the count shows
ALERT_W, ALERT_H = 68, 44                                    # the bubble: the bell, then a slot for "1".."9+"
# engine: the bubble's left edge (its tail lower left) or right edge (tail lower right), its centre y, fill, edge
ALERT_BUBBLES = {
    'claude': ((186, 'right'), 168, (246, 242, 238), (246, 242, 238)),
    'codex': ((290, 'left'), 160, CX_FILL, CX_LINE),
    'muse': ((271, 'left'), 150, (246, 244, 240), (205, 200, 192)),
    'fo': ((262, 'left'), 178, (255, 245, 250), (238, 214, 228)),
}


def abell(d, cx, cy, s, col):
    d.pieslice([cx - 5 * s, cy - 6 * s, cx + 5 * s, cy + 4 * s], 180, 360, fill=col)
    d.rectangle([cx - 5 * s, cy - 1 * s, cx + 5 * s, cy + 3 * s], fill=col)
    d.rectangle([cx - 6.5 * s, cy + 3 * s, cx + 6.5 * s, cy + 4.5 * s], fill=col)
    d.ellipse([cx - 1.6 * s, cy + 4.5 * s, cx + 1.6 * s, cy + 7 * s], fill=col)


def bell_bubble(im, edge_x, cy, k, fill, edge, angle):
    """The bubble, `k` 0..1 popping it in with a little overshoot from its tail's side, the blue bell at its left
    swung `angle` degrees about its top. Returns the count slot's centre. No anti-aliasing (exact_overlay keeps a
    handful of colours)."""
    s = (1.0 + 0.18 * math.sin(k * math.pi) if k < 1 else 1.0) * min(1.0, k * 1.6)
    w, h = ALERT_W * s, ALERT_H * s
    x0 = edge_x[0] if edge_x[1] == 'left' else edge_x[0] - w
    d = ImageDraw.Draw(im)
    if edge_x[1] == 'left':
        tx, far = x0 + 11 * s, -1
    else:
        tx, far = x0 + w - 11 * s, 1
    d.polygon([(tx - 6 * s, cy + h / 2 - 2), (tx + 6 * s, cy + h / 2 - 2), (tx + far * 10 * s, cy + h / 2 + 11 * s)], fill=edge)
    d.rounded_rectangle([x0, cy - h / 2, x0 + w, cy + h / 2], radius=13 * s, fill=fill, outline=edge, width=2)
    d.polygon([(tx - 4 * s, cy + h / 2 - 3), (tx + 4 * s, cy + h / 2 - 3), (tx + far * 7 * s, cy + h / 2 + 7 * s)], fill=fill)
    bell = Image.new('RGBA', (80, 80), (0, 0, 0, 0))
    abell(ImageDraw.Draw(bell), 40, 40, 1.75 * s, ABLUE)
    bell = bell.rotate(angle, resample=Image.NEAREST, center=(40, 40 - 9 * s))
    im.alpha_composite(bell, (round(x0 + 21 * s - 40), round(cy - 1.5 * s - 40)))
    return round(x0 + 48 * s), round(cy)


def alert_bubbles(edge_x, cy, fill, edge):
    """The overlay per step, on a glass-sized canvas, and the count slot's centre on the glass (None while popping)."""
    out, slots = [], []
    for t in range(ALERT_STEPS):
        im = Image.new('RGBA', (466, 466), (0, 0, 0, 0))
        k = min(1.0, (t - 3) / 3)
        slot = None
        if k > 0:
            rest = t == ALERT_STEPS - 1                      # the bubble held after the ring: still, not lifted
            angle = 0 if rest or t < ALERT_POP else ALERT_RING[(t - ALERT_POP) % len(ALERT_RING)]
            lift = 0 if rest else (2 if ((t + 1) // 2) % 2 else 0)
            slot = bell_bubble(im, edge_x, cy - lift, k, fill, edge, angle)
        out.append(im)
        slots.append(slot if t >= ALERT_POP else None)
    return out, slots


def generate_alert(prefix, engine, work_code, work_prefix):
    """The bell bubble over the working scene; `work_code` is the working scene's generated C, read for its origin."""
    edge_x, cy, fill, edge = ALERT_BUBBLES[engine]
    m = re.search(rf'ht_pet_scene_t {work_prefix} = {{(-?\d+),(-?\d+),[^,]*,[^,]*,\d+,\d+,[^,]*,(-?\d+),(-?\d+),', work_code)
    w, h, dx, dy = map(int, m.groups())
    ox, oy = (466 - w) // 2 + dx, 233 - h // 2 + 4 + dy             # focus.c scene_origin, bias 4
    images, slots = alert_bubbles(edge_x, cy, ImageColor.getrgb(fill) if isinstance(fill, str) else fill,
                                  ImageColor.getrgb(edge) if isinstance(edge, str) else edge)
    shapes, opal = exact_overlay(images)
    ov = prefix + '_ov'
    out = [f'static const uint16_t {ov}_pal[{len(opal)}] = {{' + ','.join(str(0 if k == 0 else rgb565_panel(c)) for k, c in enumerate(opal)) + '};\n']
    code, order, n, nbytes = cell_frames(ov, [(c_, r_, g_) for c_, r_, g_, _ in shapes], f'{ov}_pal')
    out += code
    out.append(f'static const uint8_t {ov}_loop[{len(order)}] = {{' + ','.join(map(str, order)) + '};\n')
    oat = [(x - ox, y - oy) if (x or y) else (0, 0) for *_, (x, y) in shapes]
    out.append(f'static const int16_t {ov}_at[{len(oat)}][2] = {{' + ','.join(f'{{{x},{y}}}' for x, y in oat) + '};\n')
    out.append(f'static const ht_pet_overlay_t {ov} = {{{ov}_frames,{ov}_loop,{ov}_at}};\n')
    # count_at: the slot's centre from the working scene's origin, {0,0} = no count on that step
    cat = [(x - ox, y - oy) if c else (0, 0) for c in slots for x, y in [c or (0, 0)]]
    assert all(c != (0, 0) for c, sl in zip(cat, slots) if sl)
    out.append(f'static const int16_t {prefix}_count_at[{len(cat)}][2] = {{' + ','.join(f'{{{x},{y}}}' for x, y in cat) + '};\n')
    out.append(f'static const ht_pet_scene_t {prefix} = {{0,0,NULL,NULL,{ALERT_STEPS},{ALERT_MS},&{ov},0,0,NULL,NULL,NULL,'
               f'{prefix}_count_at,NULL}};\n')
    return out, n, nbytes + len(opal) * 2 + len(cat) * 4


# ---- THE RELAXING SCENES: the resting face laid out like the working one (owner, 2026-10-09, mockup/relaxing.html) ----
# Claude juggles three balls, Codex throws and catches its paper plane, Muse keeps a beach ball up off its head
# (mockup/muse-play.html D, owner 2026-10-09: it moves as a whole, never bending a joint); 24 steps each. The
# bodies are stored like the other scenes (palette cells, cell 1) and placed where the mockup's glass has them (bias 4,
# as the working scene); the balls are NOT stored: per step a few shapes (ht_pet_shapes_t) that focus.c
# draws as ring arcs. Claude's and Muse's come from assets/pets/<engine>/relax{/,.json} (exported by
# mockup/relax_export.py from clawd_juggle.py B and muse_play.py D); Codex's from its pack, drawn here (relaxing.py).
RELAX_N = 24
RELAX_BIAS = 4


def relax_shapes(prefix, shapes, x0, y0):
    """The JSON shapes (glass px) as ht_pet_shape_t from the scene's origin (x0, y0), in sixteenths of a px."""
    count = len(shapes[0])
    assert all(len(st) == count for st in shapes) and 0 < count <= 28    # focus.c: 11 runs + these <= HT_RUNS (40)
    rows = []
    for st in shapes:
        for sh in st:
            kind, cx, cy = sh[0], round((sh[1] - x0) * 16), round((sh[2] - y0) * 16)
            if kind == 'none':
                rows.append((cx, cy, 0, 0, 0, 0, 0))
            elif kind == 'disc':          # the band from the centre (a 1/2 px inside it) out to r: fully covered at the centre
                R = round(sh[3] * 16)
                rows.append((cx, cy, max(0, (R - 8) // 2), R + 8, 0, 180, rgb565(sh[4])))
            else:
                r, w, mid, half, col = sh[3:8]
                rows.append((cx, cy, round(r * 16), max(1, round(w * 16)), int(mid), int(half), rgb565(col)))
    out = [f'static const ht_pet_shape_t {prefix}_shape_at[{len(rows)}] = {{' +
           ','.join('{' + ','.join(map(str, r)) + '}' for r in rows) + '};\n',
           f'static const ht_pet_shapes_t {prefix}_shapes = {{{count},{prefix}_shape_at}};\n']
    return out, len(rows) * 14


def generate_json_relax(prefix, folder, xmas=False):
    """Claude's or Muse's relaxing scene from assets/pets/<engine>/relax (poses) and relax.json (steps, shapes)."""
    meta = json.loads((folder.parent / 'relax.json').read_text())
    bodies = [Image.open(p).convert('RGBA') for p in sorted(folder.glob('*.png'))]
    bodies = [im.copy() for im in bodies]
    for im in bodies:
        im.putalpha(im.getchannel('A').point(lambda a: 255 if a >= 128 else 0))
    x0, y0 = meta['body_at']
    if xmas:
        bodies, pad = xmas_dress('claude', 'relax', bodies)
        xmas_snow(bodies, 'claude', 'relax', len(meta['steps']) * meta['step_ms'])
        x0, y0 = x0 - pad[0], y0 - pad[1]
    w, h = bodies[0].size
    assert w < 256 and h < 256 and len(meta['steps']) == RELAX_N
    grids, palette = quantise_pieces(bodies, XMAS_COLOURS if xmas else ())
    out = [f'static const uint16_t {prefix}_pal[{len(palette)}] = {{' + ','.join(str(0 if k == 0 else rgb565_panel(c)) for k, c in enumerate(palette)) + '};\n']
    code, order, n, nbytes = cell_frames(prefix, [(w, h, g) for g in grids], f'{prefix}_pal')
    out += code
    loop = [order[st[0]] for st in meta['steps']]
    dys = [st[1] for st in meta['steps']]
    out.append(f'static const uint8_t {prefix}_loop[{len(loop)}] = {{' + ','.join(map(str, loop)) + '};\n')
    out.append(f'_Static_assert(sizeof {prefix}_loop == {RELAX_N}, "{prefix}: steps");\n')
    dy_ref = 'NULL'
    if any(dys):
        out.append(f'static const int8_t {prefix}_dy[{len(dys)}] = {{' + ','.join(map(str, dys)) + '};\n')
        dy_ref = f'{prefix}_dy'
        nbytes += len(dys)
    scode, sbytes = relax_shapes(prefix, meta['shapes'], x0, y0)
    out += scode
    dx, dy = x0 - (466 - w) // 2, y0 - (233 - h // 2 + RELAX_BIAS)
    out.append(f'static const ht_pet_scene_t {prefix} = {{{w},{h},{prefix}_frames,{prefix}_loop,{RELAX_N},{meta["step_ms"]},'
               f'NULL,{dx},{dy},NULL,NULL,{dy_ref},NULL,&{prefix}_shapes}};\n')
    return out, n, nbytes + sbytes + len(palette) * 2


# Codex plays with its paper plane (relaxing.py, from clawd-on-desk's cloudling-juggling.gif): holds it up, throws it,
# the plane laps round it (behind its head, then in front) and comes back to be caught. The robot is the pack's waving
# 1-2 (hand up, the throw, the catch) and idle 0-1 (watching; a happy squint while the plane is behind it); the plane
# and its dotted trail are the overlay, one sprite per step, the part behind the robot cut out of it.
XRELAX_MS = 120
XROBOT_AT = (233 - 96, 234 - 104)                      # the 192 x 208 frame's top-left on the glass
XHAND = (XROBOT_AT[0] + 34, XROBOT_AT[1] + 120)        # the raised hand in waving frames 1-2
XLOOP = dict(cx=240, cy=214, rx=124, ry=44)
XTHROW, XCATCH = 3, 19                                 # the step it lets go, the step it has it back


def relax_plane(d, x, y, ang, s):
    """send_overlay's plane (nose at +x), turned to `ang` about its centre and scaled by `s`."""
    c, sn = math.cos(ang), math.sin(ang)

    def T(pts):
        return [(x + ((px - 15) * c - (py - 9) * sn) * s, y + ((px - 15) * sn + (py - 9) * c) * s) for px, py in pts]
    d.polygon(T([(0, 10), (30, 0), (12, 18)]), fill=CX_BAR_HI, outline=CX_LINE)
    d.polygon(T([(12, 18), (30, 0), (15, 11)]), fill=CX_BAR)


def relax_loop_at(k):
    """The plane at k (0 at the hand .. 1 back at it): one lap of an ellipse round the robot; depth < 0 behind it."""
    a = math.pi + 2 * math.pi * k
    ex, ey = XLOOP['cx'] + XLOOP['rx'] * math.cos(a), XLOOP['cy'] + XLOOP['ry'] * math.sin(a)
    w = math.sin(math.pi * k) ** 0.5
    return XHAND[0] + (ex - XHAND[0]) * w, XHAND[1] + (ey - XHAND[1]) * w, math.sin(a)


def codex_relax_robot(n, wave, idle):
    """The robot frame at step n."""
    if n < XTHROW:
        return wave[1]
    if n == XTHROW:
        return wave[2]
    if n < XCATCH - 1:
        return idle[1 if 8 <= n <= 12 else 0]
    if n == XCATCH - 1:
        return wave[2]
    return wave[1]


def codex_relax_plane(n, body):
    """The plane's overlay image (glass-sized) at step n; `body` (glass-sized) is the robot it hides behind, the
    Christmas twin's dressed one with its hat."""
    props = Image.new('RGBA', (466, 466), (0, 0, 0, 0))
    d = ImageDraw.Draw(props)
    if XTHROW < n < XCATCH:
        k = (n - XTHROW) / (XCATCH - XTHROW)
        x, y, depth = relax_loop_at(k)
        (bx, by, _), (fx, fy, _) = relax_loop_at(max(0, k - 0.01)), relax_loop_at(min(1, k + 0.01))
        for j in range(2, 9):                          # the dotted trail, thinning out
            kk = k - j * 0.02
            if kk <= 0:
                break
            tx, ty, td = relax_loop_at(kk)
            r = (2.6 if td > 0 else 2.0) * (1 - j / 11)
            d.ellipse((tx - r, ty - r, tx + r, ty + r), fill=CX_BAR)
        relax_plane(d, x, y, math.atan2(fy - by, fx - bx), 1.35 + 0.3 * depth)
        if depth < 0:                                  # behind the robot: hidden where it is
            behind = body.getchannel('A').point(lambda v: 255 if v >= 128 else 0)
            props.putalpha(ImageChops.subtract(props.getchannel('A'), behind))
    else:                                              # in the hand, nose up and out
        relax_plane(d, XHAND[0] - 2, XHAND[1] - 14, -1.1, 1.25)
    props.putalpha(props.getchannel('A').point(lambda v: 255 if v >= 128 else 0))
    return props


def generate_codex_relax(prefix, xmas=False):
    wave, idle = pack_frames('waving', 4), pack_frames('idle', 6)
    robots = [wave[1], wave[2], idle[0], idle[1]]
    ink = [f.getchannel('A').getbbox() for f in robots]
    box = (min(b[0] for b in ink), min(b[1] for b in ink), max(b[2] for b in ink), max(b[3] for b in ink))
    which = [next(i for i, r in enumerate(robots) if r is codex_relax_robot(n, wave, idle)) for n in range(RELAX_N)]
    shown = [(r, XROBOT_AT) for r in robots]
    if xmas:
        dressed, pad = xmas_dress('codex', 'relax', [f.crop(box) for f in robots])
        box = (box[0] - pad[0], box[1] - pad[1], box[2] + pad[2], box[3] + pad[3])
        gx, gy = XROBOT_AT[0] + box[0], XROBOT_AT[1] + box[1]          # the grown frame's top-left on the glass
        shown = [(f, (gx, gy)) for f in dressed]                         # the plane goes behind the hat too
    bodies = []
    for im, at in shown:
        bodies.append(Image.new('RGBA', (466, 466), (0, 0, 0, 0)))
        bodies[-1].alpha_composite(im, at)
    props = [codex_relax_plane(n, bodies[i]) for n, i in enumerate(which)]
    if xmas:
        xmas_snow(dressed, 'codex', 'relax', RELAX_N * XRELAX_MS, clear=set().union(*(x_ink(p, -gx, -gy) for p in props)))
    w, h = box[2] - box[0], box[3] - box[1]
    assert w < 256 and h < 256
    grids, palette = quantise_pieces(dressed, XMAS_COLOURS) if xmas else quantise_robot(robots, box)
    out = [f'static const uint16_t {prefix}_pal[{len(palette)}] = {{' + ','.join(str(0 if k == 0 else rgb565_panel(c)) for k, c in enumerate(palette)) + '};\n']
    code, order, n, nbytes = cell_frames(prefix, [(w, h, g) for g in grids], f'{prefix}_pal')
    out += code
    loop = [order[i] for i in which]
    out.append(f'static const uint8_t {prefix}_loop[{len(loop)}] = {{' + ','.join(map(str, loop)) + '};\n')
    out.append(f'_Static_assert(sizeof {prefix}_loop == {RELAX_N}, "{prefix}: steps");\n')
    x0, y0 = XROBOT_AT[0] + box[0], XROBOT_AT[1] + box[1]       # the scene's origin on the glass
    shapes, opal = exact_overlay(props)
    ov = prefix + '_ov'
    out.append(f'static const uint16_t {ov}_pal[{len(opal)}] = {{' + ','.join(str(0 if k == 0 else rgb565_panel(c)) for k, c in enumerate(opal)) + '};\n')
    ocode, oorder, on, obytes = cell_frames(ov, [(c, r, g) for c, r, g, _ in shapes], f'{ov}_pal')
    out += ocode
    out.append(f'static const uint8_t {ov}_loop[{len(oorder)}] = {{' + ','.join(map(str, oorder)) + '};\n')
    at = [(x - x0, y - y0) if (x or y) else (0, 0) for *_, (x, y) in shapes]
    out.append(f'static const int16_t {ov}_at[{len(at)}][2] = {{' + ','.join(f'{{{x},{y}}}' for x, y in at) + '};\n')
    out.append(f'static const ht_pet_overlay_t {ov} = {{{ov}_frames,{ov}_loop,{ov}_at}};\n')
    dx, dy = x0 - (466 - w) // 2, y0 - (233 - h // 2 + RELAX_BIAS)
    out.append(f'static const ht_pet_scene_t {prefix} = {{{w},{h},{prefix}_frames,{prefix}_loop,{RELAX_N},{XRELAX_MS},'
               f'&{ov},{dx},{dy},NULL,NULL,NULL,NULL,NULL}};\n')
    return out, n + on, nbytes + obytes + (len(palette) + len(opal)) * 2


RELAX = {'claude': ('claude_relax', lambda p, xmas=False: generate_json_relax(p, CLAUDE / 'relax', xmas)),
         'codex': ('codex_relax', generate_codex_relax),
         'muse': ('muse_relax', lambda p: generate_json_relax(p, MUSE / 'relax')),
         'fo': ('fo_relax', lambda p: generate_json_relax(p, FO / 'relax'))}


# engine -> (working scene, listening scene, sending scene): prefix, loop, size in cells, step_ms, steps; levels
# (Codex's: prefix and kind, generate_pack_scene)
SCENES = {
    'claude': (('claude_work', 'cwork'), ('claude_listen', 'clisten'), ('claude_send', 'csend')),
    'codex': (('codex_work', 'work'), ('codex_listen', 'listen'), ('codex_send', 'send')),
    'muse': (('muse_work', 'mwork'), ('muse_listen', 'mlisten'), ('muse_send', 'msend')),
    'fo': (('fo_work', 'fwork'), ('fo_listen', 'flisten'), ('fo_send', 'fsend')),
}
# engine -> its second working scene (ht_pet_t.working_alt), which focus.c picks at random against the first each time
# the working face starts showing (owner, 2026-10-16: mockup/clawd_build.py, Clawd in a hard hat hammering a nail,
# 32 steps of 55 ms). The alert stays the chef's (generate_alert reads SCENES' working scene); focus.c places its bubble
# from the scene that plays, which puts it beside the builder's hat as beside the chef's.
WORKING_ALT = {'claude': 'claude_build'}


# ---- CHRISTMAS (#5142: #5140's look A, the PM's pick; Builder08's xmas.c on #5142 ported to the dial's frames) ----
# pets_xmas.c holds a twin of Claude's and Codex's pets (ht_pets_xmas[], pets_xmas.h) made from today's sources with
# today's loops, steps, timing and frame list: a Santa hat on the pet (Claude's chef and builder hats turned red with
# a white band instead), a gift beside it in the relaxing scene, and snow on the frame's bare black. Every shape is
# whole cells of the pet's art grid (1 px in a scene, 2 px in the small pet's 2x drawing), never anti-aliased. The art
# is in the frame, so what focus.c draws after it (props, bubbles, bars, waves, balls) stays on top. A frame grows to
# hold a hat or the gift, and its scene's place moves by as much, so the pet is where it is today on the glass.
XRED, XRED_D, XWHITE, XGREEN, XGREEN_D = (212, 47, 47), (154, 29, 34), (246, 243, 238), (47, 154, 78), (31, 110, 55)
XMAS_COLOURS = (XRED, XRED_D, XWHITE, XGREEN, XGREEN_D)
XMAS_PETS = ('claude', 'codex')
XMAS_MARGIN = 160            # room around a frame while the art is drawn; the frame is then cut to its ink


def x_body(c):
    r, g, b = c
    return r >= 150 and r - g >= 40 and r - b >= 60 and g - b < 75 and g >= 50


def x_chef(c):
    return min(c) >= 150 and max(c) - min(c) <= 50


def x_hard_hat(c):
    r, g, b = c
    return r >= 170 and g >= 100 and b <= 130 and g - b >= 60


def x_screen(c):
    r, g, b = c
    return r < 70 and g < 80 and 30 <= b <= 150 and b > r + 8


def x_pixels(im):
    """A frame as quantise_pieces sees it: per px its colour over black as the panel's RGB565 reads back (what
    xmas.c's tests see; the hard hat's shade is body-coloured in 8 bits, not in 565), None where nothing is drawn."""
    rgb = Image.alpha_composite(Image.new('RGBA', im.size, (0, 0, 0, 255)), im).convert('RGB').get_flattened_data()
    return [((r >> 3) * 255 // 31, (g >> 2) * 255 // 63, (b >> 3) * 255 // 31) if a and (r, g, b) != (0, 0, 0) else None
            for (r, g, b), a in zip(rgb, im.getchannel('A').get_flattened_data())]


def claude_measure(m, w, h, z):
    """Clawd's body block (xmas.c claude_measure): its top and bottom rows and, at its narrowest (no arms), its x span."""
    rs, re_, maxrun = [-1] * h, [-1] * h, 0
    for y in range(h):
        row, x, best = m[y * w:(y + 1) * w], 0, 0
        while x < w:
            if row[x] is None:
                x += 1
                continue
            s, nb = x, 0               # a run of ink (eyes and highlights in it), counted when mostly body
            while x < w and row[x] is not None:
                nb += x_body(row[x])
                x += 1
            if nb * 2 >= x - s and x - s > best:
                best, rs[y], re_[y] = x - s, s, x
        maxrun = max(maxrun, best)
    if not maxrun:
        return None
    wide = maxrun * 45 // 100
    y = 0
    while y < h and (rs[y] < 0 or re_[y] - rs[y] < wide):
        y += 1
    ty = y
    # down while the row is as wide and over the same x (a prop beside the feet, the builder's plank, is not the body)
    while y < h and rs[y] >= 0 and re_[y] - rs[y] >= wide and min(re_[y], re_[ty]) - max(rs[y], rs[ty]) > (re_[ty] - rs[ty]) // 2:
        y += 1
    by = y - 1
    rows = range(ty + 4 * z, by - 4 * z + 1)
    narrow = min(rows, key=lambda r: re_[r] - rs[r]) if rows else ty
    return ty, by, rs[narrow], re_[narrow]


def codex_measure(m, w, h):
    """The robot's face screen (xmas.c codex_measure): its box, the head's top over it, and the head's tilt."""
    ys = [i // w for i, c in enumerate(m) if c is not None]
    if not ys:
        return None
    iy0, iy1 = min(ys), max(ys)
    lim = iy0 + (iy1 - iy0) * 55 // 100
    rowc = [sum(1 for c in m[y * w:(y + 1) * w] if c and x_screen(c)) if iy0 <= y <= lim else 0 for y in range(h)]
    best = max(rowc)
    if not best:
        return None
    sy0 = sy1 = rowc.index(best)
    while sy0 > 0 and rowc[sy0 - 1] >= best * 35 // 100:
        sy0 -= 1
    while sy1 < h - 1 and rowc[sy1 + 1] >= best * 35 // 100:
        sy1 += 1
    colc = [sum(1 for y in range(sy0, sy1 + 1) if m[y * w + x] and x_screen(m[y * w + x])) for x in range(w)]
    best = max(colc)
    sx0 = sx1 = colc.index(best)
    while sx0 > 0 and colc[sx0 - 1] >= best * 35 // 100:
        sx0 -= 1
    while sx1 < w - 1 and colc[sx1 + 1] >= best * 35 // 100:
        sx1 += 1
    # The tilt: the screen's top edge a fifth in from each side.
    sw = sx1 - sx0
    edge = [next((y for y in range(max(0, sy0 - 20), sy1) if m[y * w + x] and x_screen(m[y * w + x])), None)
            for x in (sx0 + sw // 5, sx1 - sw // 5)]
    ang = math.atan2(edge[1] - edge[0], sw - 2 * (sw // 5)) if None not in edge else 0.0
    ang = max(-0.45, min(0.45, ang))
    scx = (sx0 + sx1) // 2
    top = next((y for y in range(sy0) if m[y * w + scx] is not None), sy0)
    return sx0, sx1, sy0, sy1, top, ang


class XCanvas:
    """A frame on a larger canvas while the art is drawn: cells of z px, cell (0, 0) at the frame's top-left."""

    def __init__(self, im, z, protect=None):
        self.im = Image.new('RGBA', (im.width + 2 * XMAS_MARGIN, im.height + 2 * XMAS_MARGIN), (0, 0, 0, 0))
        self.im.paste(im, (XMAS_MARGIN, XMAS_MARGIN))
        self.px, self.z, self.protect = self.im.load(), z, protect
        self.art = None                                  # the box of what the art drew, for the frame's growth

    def snap(self, v):
        return v - (v - XMAS_MARGIN) % self.z

    def cell(self, x, y, ink):
        for py in range(y, y + self.z):
            for qx in range(x, x + self.z):
                if not (0 <= qx < self.im.width and 0 <= py < self.im.height):
                    continue
                if self.protect and self.protect(self.px[qx, py]):
                    continue
                self.px[qx, py] = ink + (255,)
                a = self.art or (qx, py, qx + 1, py + 1)
                self.art = (min(a[0], qx), min(a[1], py), max(a[2], qx + 1), max(a[3], py + 1))

    def cells(self, x0, y0, x1, y1):
        """The cells whose top-left lies in [x0, x1) x [y0, y1), each with its centre."""
        z = self.z
        for y in range(self.snap(math.floor(y0)), math.ceil(y1), z):
            for x in range(self.snap(math.floor(x0)), math.ceil(x1), z):
                yield x, y, x + z / 2, y + z / 2

    def disc(self, cx, cy, r):
        """The cells whose centre is within r of (cx, cy)."""
        z = self.z
        for y in range(self.snap(math.floor(cy - r - z)), math.ceil(cy + r) + 1, z):
            dy = y + z / 2 - cy
            if dy * dy > r * r:
                continue
            half = math.sqrt(r * r - dy * dy)
            for x in range(self.snap(math.floor(cx - half - z)), math.ceil(cx + half) + 1, z):
                if abs(x + z / 2 - cx) <= half:
                    yield x, y


def santa_hat(cv, cx, cy, W, ang, sign):
    """xmas.c santa_hat: a brim 0.2 W tall with round ends at (cx, cy), a cone curving up from it to a tip 0.05 W wide
    that leans toward `sign`, the pompom at (0.5 W sign, -0.66 W); the hat turned by `ang`. The cone's lower edge on
    the far side is the red's shade."""
    ca, sa = math.cos(ang), math.sin(ang)

    def local(x, y):
        dx, dy = x - cx, y - cy
        return dx * ca + dy * sa, -dx * sa + dy * ca

    def tile(lx, ly):
        return cx + lx * ca - ly * sa, cy + lx * sa + ly * ca

    hb, p2x, p2y = 0.2 * W, 0.5 * W * sign, -0.66 * W
    p1x, p1y, p0y = 0.06 * W * sign, -W, -hb * 0.2
    part, z = {}, cv.z
    for i in range(65):            # the cone: discs along a quadratic curve, above the brim's middle
        s = i / 64
        bx, by = 2 * s * (1 - s) * p1x + s * s * p2x, (1 - s) ** 2 * p0y + 2 * s * (1 - s) * p1y + s * s * p2y
        for x, y in cv.disc(*tile(bx, by), 0.43 * W * (1 - s) + 0.05 * W * s):
            if local(x + z / 2, y + z / 2)[1] <= 0:
                part.setdefault((x, y), 1)
    reach = W / 2 + hb
    for x, y, mx, my in cv.cells(cx - reach, cy - reach, cx + reach, cy + reach):
        lx, ly = local(mx, my)
        rr = hb / 2
        ex = abs(lx) - (W / 2 - rr)
        if abs(ly) <= rr and abs(lx) <= W / 2 and (ex <= 0 or ex * ex + ly * ly <= rr * rr):
            part[(x, y)] = 2
    for xy in cv.disc(*tile(p2x, p2y), 0.13 * W):
        part[xy] = 3
    for (x, y), p in part.items():
        cv.cell(x, y, XWHITE if p > 1 else XRED_D if (x + z * sign, y + z) not in part else XRED)


def x_gift(cv, x0, ground, gw, gh):
    """xmas.c gift: a green box under a lid, a red ribbon down its middle, a bow of two loops and a knot on top,
    standing on `ground`."""
    z, y0, mid = cv.z, ground - gh, gw / 2
    lid, rib = gh * 0.28, max(z * 2, int(gw * 0.16))
    for x, y, mx, my in cv.cells(x0 - gw, ground - gh * 1.6, x0 + gw * 2, ground + 1):
        u, v = mx - x0, my - y0
        ink = None
        for k in (-1, 1):
            ex, ey = (u - (mid + k * gw * 0.17)) / (gw * 0.20), (v + gh * 0.10) / (gh * 0.16)
            if ex * ex + ey * ey <= 1 and v < 0:
                ink = XRED if ex * ex + ey * ey > 0.35 else 0          # a loop: its ring, open in the middle
                break
        if ink is None:
            if abs(u - mid) <= z * 1.5 and -z * 2.5 <= v < 0:
                ink = XRED_D
            elif v < 0 or v >= gh or u < 0 or u >= gw or (v >= lid and (u < z or u >= gw - z)):
                ink = 0                                                  # the box a cell narrower than the lid
            elif abs(u - mid) <= rib / 2:
                ink = XRED
            elif v < lid:
                ink = XGREEN_D if v >= lid - z else XGREEN
            else:
                ink = XGREEN_D if u >= gw - 3 * z else XGREEN
        if ink:
            cv.cell(x, y, ink)


def x_recolour(cv, m, w, h, body, scene):
    """xmas.c claude_paint for the chef's toque and the builder's hard hat: red (its shade where the hat is darker), a
    white band at the bottom, a white pompom on top, in place of a second hat."""
    ty, _, lx, rx = body
    is_hat, z, wb3 = (x_chef if scene == 'work' else x_hard_hat), cv.z, (rx - lx) / 3
    hat = [(x, y) for y in range(min(h, ty + 2 * z)) for x in range(w)
           if m[y * w + x] and is_hat(m[y * w + x]) and lx - wb3 < x < rx + wb3]
    if not hat:
        return
    x0, x1 = min(x for x, _ in hat), max(x for x, _ in hat)
    y0, y1 = min(y for _, y in hat), max(y for _, y in hat)

    def count(y):
        return sum(1 for x in range(x0, x1 + 1) if m[y * w + x] and is_hat(m[y * w + x]))
    if scene == 'work':          # the toque's band: the rows at the bottom as wide as its last ones (xmas.c takes the
        # last row alone, which at 1 px is its rounded corners' and stops the band after two rows)
        band, wb = y1, max(count(y) for y in range(max(y0, y1 - 3 * z + 1), y1 + 1))
        while band > y0 and abs(count(band - 1) - wb) <= 3 * z:
            band -= 1
    else:                        # the hard hat's brim
        band = y1 - (y1 - y0) * 18 // 100
    for y in range(y0, y1 + 1):
        for x in range(x0, x1 + 1):
            c = m[y * w + x]
            if c and is_hat(c):
                ink = XWHITE if y >= band else XRED if sum(c) // 3 >= (215 if scene == 'work' else 150) else XRED_D
                cv.cell(XMAS_MARGIN + x, XMAS_MARGIN + y, ink)
    r = (x1 - x0) * (0.11 if scene == 'work' else 0.09)
    for x, y in cv.disc(XMAS_MARGIN + (x0 + x1) / 2, XMAS_MARGIN + y0 + r * 0.35, r):
        cv.cell(x, y, XWHITE)


def x_snow(im, engine, scene, period, z, clear):
    """xmas.c xmas_snow at its loop's start (t 0), the same moment for every frame of a scene, so a flake stays put
    while the poses change: one drift down per `period`, swaying; a flake comes and goes small. Drawn only where the
    frame is bare (transparent or black); a flake on or beside `clear` (the overlay's ink, frame px) is left out
    whole."""
    px, w, h = im.load(), im.width, im.height
    seed = 2166136261
    for ch in engine + scene:
        seed = ((seed ^ ord(ch)) * 16777619) & 0xFFFFFFFF

    def rnd():
        nonlocal seed
        seed = (seed * 1664525 + 1013904223) & 0xFFFFFFFF
        return (seed >> 8) / 16777216
    drift = min(200.0, max(70.0, period * 0.045))
    for _ in range(max(8, w * h // 13000)):
        fx, fy, ph, sz = rnd(), rnd(), rnd(), rnd()
        u = ph
        x = 6 + fx * (w - 12) + 2.5 * z * math.sin(6.2831853 * (u * 2 + ph))
        y = -drift * 0.2 + fy * (h - drift * 0.6) + u * drift
        big = 0.14 < u < 0.86 and sz > 0.35
        r = (1.6 * z if z >= 2 else 2.3) if big else (0.8 * z if z >= 2 else 1.2)
        flake = [(qx, py) for yy in range(int(y - r - z), int(y + r + z) + 1)
                 for xx in range(int(x - r - z), int(x + r + z) + 1)
                 if not (xx % z or yy % z or (xx + z / 2 - x) ** 2 + (yy + z / 2 - y) ** 2 > r * r)
                 for py in range(yy, yy + z) for qx in range(xx, xx + z) if 0 <= qx < w and 0 <= py < h]
        if any((qx + a, py + b) in clear for qx, py in flake for a in (-1, 0, 1) for b in (-1, 0, 1)):
            continue
        for qx, py in flake:
            if not px[qx, py][3] or px[qx, py][:3] == (0, 0, 0):
                px[qx, py] = XWHITE + (255,)


def x_ink(im, x0, y0, cell=1):
    """An overlay image's ink as frame px: its top-left at (x0, y0) in the frame, each of its px `cell` px square."""
    a = im.getchannel('A').load()
    return {(x0 + x * cell + i, y0 + y * cell + j) for y in range(im.height) for x in range(im.width) if a[x, y]
            for i in range(cell) for j in range(cell)}


def xmas_snow(frames, engine, scene, period, z=1, clear=frozenset()):
    """One snow on a scene's dressed frames (xmas_dress), each stored picture once, at the start of the scene's
    `period` ms loop; no flake on or beside `clear`, the overlay's ink at any step (frame px)."""
    for im in {id(f): f for f in frames}.values():
        x_snow(im, engine, scene, period, z, clear)


def xmas_moved(d, today, size, pad):
    """A scene's dx, dy that keep its frames' old pixels where they were on the glass, the frame grown to `size` by
    `pad` (left, top, right, bottom) from `today`'s size (focus.c scene_origin centres w x h)."""
    return (d[0] + (466 - today[0]) // 2 - (466 - size[0]) // 2 - pad[0], d[1] + size[1] // 2 - today[1] // 2 - pad[1])


def xmas_dress(engine, scene, frames, z=1):
    """The look on a scene's frames (one size, RGBA): returns them dressed, all one size again, and how far that
    grew each side (left, top, right, bottom); the chef's and the builder's grow by their pompom. Frames that today's
    palette makes one (cell_frames stores them once) stay one picture, so the frame list keeps its length. The snow
    is xmas_snow's, once the overlay's place in the grown frame is known."""
    w, h = frames[0].size
    pixels = [x_pixels(f) for f in frames]
    same = [tuple(g) for g in quantise_pieces(frames)[0]]
    if scene == 'relax':               # the pet's reach over every frame: the gift stands past it
        ink = [(i % w, i // w) for m in pixels for i, c in enumerate(m) if c is not None]
        reach, ground = max(x for x, _ in ink), max(y for _, y in ink)
    done, canvases = {}, []
    for f, m, key in zip(frames, pixels, same):
        if key not in done:
            # Claude's listening hat goes under the headphones' band.
            cv = XCanvas(f, z, (lambda p: p[3] and p[2] > p[0] + 10) if (engine, scene) == ('claude', 'listen') else None)
            if scene == 'relax':           # the gift first, on the scene's ground just past the pet's reach
                gw, gh, gap = (30 * z, 24 * z, 6 * z) if engine == 'claude' else (56, 46, 10)
                x_gift(cv, cv.snap(XMAS_MARGIN + reach + gap), cv.snap(XMAS_MARGIN + ground + 1), gw, gh)
            if engine == 'claude':
                body = claude_measure(m, w, h, z)
                assert body, f'claude {scene}: no body'
                if scene in ('work', 'build'):
                    x_recolour(cv, m, w, h, body, scene)
                else:
                    ty, _, lx, rx = body
                    hw = 0.74 * (rx - lx)
                    santa_hat(cv, XMAS_MARGIN + (lx + rx) / 2 - (rx - lx) * 0.04, XMAS_MARGIN + ty + hw * 0.03, hw, 0.0, 1)
            else:
                face = codex_measure(m, w, h)
                assert face, f'codex {scene}: no face'
                sx0, sx1, sy0, sy1, top, ang = face
                scx, scy = (sx0 + sx1) / 2, (sy0 + sy1) / 2
                d = scy - (top + 0.36 * (sy0 - top))      # from the screen's centre up to where the brim sits
                santa_hat(cv, XMAS_MARGIN + scx + d * math.sin(ang), XMAS_MARGIN + scy - d * math.cos(ang),
                          (sx1 - sx0) * 1.05, ang, 1)
            done[key] = cv
        canvases.append(done[key])
    box = [XMAS_MARGIN, XMAS_MARGIN, XMAS_MARGIN + w, XMAS_MARGIN + h]
    for cv in done.values():
        if cv.art:
            box = [min(box[0], cv.art[0]), min(box[1], cv.art[1]), max(box[2], cv.art[2]), max(box[3], cv.art[3])]
    box[0], box[1] = box[0] - (box[0] - XMAS_MARGIN) % z, box[1] - (box[1] - XMAS_MARGIN) % z
    crops = {id(cv): cv.im.crop(tuple(box)) for cv in done.values()}
    out = [crops[id(cv)] for cv in canvases]
    return out, (XMAS_MARGIN - box[0], XMAS_MARGIN - box[1], box[2] - XMAS_MARGIN - w, box[3] - XMAS_MARGIN - h)


def xmas_small_pet(engine, states, draw, step_ms):
    """The small pet's frames dressed (2 px cells of its 2x drawing, one size for all), as generate_pet meets them:
    returns the draw that gives them and the pet's 1x size."""
    seen, images = {}, []
    for state in states:
        for cells, _ in state():
            key = tuple(sorted(cells.items()))
            if key not in seen:
                seen[key] = len(images)
                images.append(draw(cells))
    dressed, _ = xmas_dress(engine, 'rest', images, z=2)
    xmas_snow(dressed, engine, 'rest', len(states[0]()) * step_ms[0], z=2)
    return (lambda cells: dressed[seen[tuple(sorted(cells.items()))]]), half_size(dressed[0].size)


ARRAY = re.compile(r'^static const (\S+) (\w+)((?:\[[^\]]*\])+) = \{(.*)\};$')


def dedupe_arrays(text):
    """Each constant array once: a later array of the same element type, dimensions and body is dropped and its
    references point at the first one's name. Aliases apply to a line before it is compared, so tables of
    references that become identical collapse too."""
    seen, alias, lines = {}, {}, []
    names = re.compile(r'\b(' + '|'.join(map(re.escape, sorted(set(re.findall(r'^static const \S+ (\w+)\[', text, re.M)),
                                                                key=len, reverse=True))) + r')\b')
    for line in text.splitlines(keepends=True):
        if alias:
            line = names.sub(lambda m: alias.get(m.group(1), m.group(1)), line)
        m = ARRAY.match(line.rstrip('\n'))
        if m:
            kind, name, dims, body = m.groups()
            first = seen.setdefault((kind, dims, body), name)
            if first != name:
                alias[name] = first
                continue
        lines.append(line)
    return ''.join(lines)


def generate(xmas=False):
    """pets.c's text, or (xmas) pets_xmas.c's: Claude's and Codex's Christmas twins (CHRISTMAS)."""
    if xmas:
        out = ['// Generated by scripts/gen_pets.py. Do not edit.\n'
               "// The Christmas pets (#5142): Claude and Codex in #5140's look A, on pets.c's loops and timing.\n"
               '#include "pets_xmas.h"\n']
    else:
        out = ['// Generated by scripts/gen_pets.py. Do not edit.\n'
               '// The pets: per engine the de-duplicated frames and the idle/working/done/asking loops.\n'
               '#include "pets.h"\n']
    pre = 'xmas_' if xmas else ''
    pets = [p for p in PETS if p[0] in XMAS_PETS] if xmas else PETS
    table, counts, scene_stats = [], [], []
    for engine, prefix, (w, h), states, draw, step_ms in pets:
        prefix = pre + prefix
        cells_out = engine in CELL_PETS
        if xmas:
            draw, (w, h) = xmas_small_pet(engine, states, draw, step_ms)
        code, n_frames, loops, nbytes, rep = generate_pet(prefix, states, draw, (w, h), cells_out, CELL_PETS.get(engine, 1),
                                                          XMAS_COLOURS if xmas else ())
        out += code
        counts.append((n_frames, nbytes))
        n_steps = len(loops[0])
        assert all(len(steps) == n_steps for steps in loops) and n_steps <= STEPS
        # The loops' arrays hold HT_PET_STEPS; a shorter loop (ht_pet_t.steps) leaves the tail unused.
        rows = ['{' + ','.join(f'{{{f},{dy}}}' for f, dy in steps + [steps[-1]] * (STEPS - n_steps)) + '}' for steps in loops]
        out.append(f'static const ht_pet_step_t {prefix}_loops[HT_PET_STATES][HT_PET_STEPS] = {{' + ','.join(rows) + '};\n')
        out.append(f'static const uint16_t {prefix}_step_ms[HT_PET_STATES] = {{' + ','.join(map(str, step_ms)) + '};\n')
        refs_to = []
        for spec in SCENES.get(engine, (None, None, None)):
            if not spec:
                refs_to.append('NULL')
                continue
            sprefix = pre + spec[0]
            if spec[1] in ('cwork', 'clisten', 'csend'):
                name = spec[1][1:]
                code, n, nbytes = generate_claude_scene(sprefix, name, LEVELS if name == 'listen' else 1,
                                                        {'work': 4, 'listen': -6, 'send': 0}[name], xmas=xmas)
            elif spec[1] in ('mwork', 'mlisten', 'msend'):
                code, n, nbytes = generate_muse_scene(sprefix, spec[1][1:])
            elif spec[1] in ('fwork', 'flisten', 'fsend'):
                name = spec[1][1:]
                code, n, nbytes = generate_claude_scene(sprefix, name, LEVELS if name == 'listen' else 1,
                                                        {'work': 4, 'listen': -6, 'send': 0}[name], FO, FO_SCENES)
            elif spec[1] in ('work', 'listen', 'send'):
                code, n, nbytes = generate_pack_scene(sprefix, spec[1], xmas)
            out += code
            scene_stats.append((sprefix, n, nbytes))
            refs_to.append('&' + sprefix)
        alt = 'NULL'
        if engine in WORKING_ALT:
            aprefix = pre + WORKING_ALT[engine]
            code, n, nbytes = generate_claude_scene(aprefix, 'build', 1, 4, xmas=xmas)
            out += code
            scene_stats.append((aprefix, n, nbytes))
            alt = '&' + aprefix
        code, n, nbytes = generate_alert(f'{pre}{engine}_alert', engine, ''.join(out), pre + SCENES[engine][0][0])
        out += code
        scene_stats.append((f'{pre}{engine}_alert', n, nbytes))
        relax = 'NULL'
        if engine in RELAX:
            rprefix, gen = RELAX[engine]
            rprefix = pre + rprefix
            code, n, nbytes = gen(rprefix, xmas) if xmas else gen(rprefix)
            out += code
            scene_stats.append((rprefix, n, nbytes))
            relax = '&' + rprefix
        table.append(f'{{"{engine}",{w},{h},{"NULL" if cells_out else prefix + "_frames"},{prefix}_loops,{prefix}_step_ms,{",".join(refs_to)},{prefix + "_frames" if cells_out else "NULL"},&{pre}{engine}_alert,{0 if n_steps == STEPS else n_steps},{relax},{alt}}}')
    if xmas:
        out.append('const ht_pet_t ht_pets_xmas[] = {' + ','.join(table) + '};\n')
        out.append(f'const unsigned ht_pets_xmas_count = {len(pets)};\n')
    else:
        out.append('const ht_pet_t ht_pets[] = {' + ','.join(table) + '};\n')
        out.append(f'const unsigned ht_pet_count = {len(PETS)};\n')
    return dedupe_arrays(''.join(out)), counts, scene_stats


def main():
    habitat = root / 'main/ui/habitat'
    outputs = [(habitat / name, *generate(xmas)) for name, xmas in (('pets.c', False), ('pets_xmas.c', True))]
    if '--check' in sys.argv[1:]:
        stale = [target for target, text, *_ in outputs if not target.exists() or target.read_text() != text]
        for target in stale:
            print(f'{target} is stale: run scripts/gen_pets.py', file=sys.stderr)
        return 1 if stale else 0
    for (target, text, counts, scene_stats), pets in zip(outputs, (PETS, [p for p in PETS if p[0] in XMAS_PETS])):
        target.write_text(text)
        for (engine, *_), (n, nbytes) in zip(pets, counts):
            print(f'{engine}: {n} frames, {nbytes} bytes')
        for name, n, nbytes in scene_stats:
            print(f'{name}: {n} frames, {nbytes} bytes')
        print(f'wrote {target}: {sum(b for _, b in counts) + sum(b for *_, b in scene_stats)} bytes')
    return 0


if __name__ == '__main__':
    sys.exit(main())

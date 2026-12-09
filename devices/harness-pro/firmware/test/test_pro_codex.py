#!/usr/bin/env python3
"""main/pod/pets_codex.c (scripts/gen_pro_codex.py): scene timings, palettes, size, bars inside the bubble, the
relax plane hidden behind the robot, the black-only art's soft edges baked over black, and the black twins' edge
patches."""
import hashlib, importlib.util, math, re, sys
from pathlib import Path

from PIL import Image

fw = Path(__file__).resolve().parents[1]
src = (fw / 'main/pod/pets_codex.c').read_text()

arrays = {m[0]: [int(v) for v in re.sub(r'[{}]', ' ', m[1]).replace(',', ' ').split()] for m in
          re.findall(r'static const u?int\d+_t (\w+)\[[^\]]*\](?:\[2\])? = \{(.*?)\};\n', src)}


def scene(name):
    m = re.search(rf'ht_pet_scene_t {name} = \{{(\d+),(\d+),\w+,(\w+),(\d+),(\d+),', src)
    return int(m[1]), int(m[2]), m[3], int(m[4]), int(m[5])


def frames(name):
    body = re.search(rf'ht_cell_frame_t {name}_frames\[\d+\] = \{{(.*)\}};', src).group(1)
    return [tuple(int(v) if v.isdigit() else v for v in f.split(',')) for f in re.findall(r'\{([^{}]*)\}', body)]


def ink(name, i):
    """The inked (col, row) cells of frame i of the scene/overlay `name`, from the RLE (or raw) cells."""
    cols, rows, _, _, cells, row_at, *_ = frames(name)[i]
    data, out = arrays[cells], set()
    for r in range(rows):
        if row_at == 'NULL':
            out |= {(c, r) for c in range(cols) if data[r * cols + c]}
            continue
        p, x = arrays[row_at][r], 0
        while x < cols:
            skip, n = data[p], data[p + 1]
            out |= {(x + skip + j, r) for j in range(n) if data[p + 2 + j]}
            x += skip + n
            p += 2 + n
    return out


# steps x step_ms
for name, steps, ms, levels in (('pxc_work', 28, 120, 1), ('pxc_listen', 15, 80, 5), ('pxc_send', 15, 140, 1), ('pxc_relax', 24, 120, 1)):
    w, h, loop, n, t = scene(name)
    assert (n, t) == (steps, ms), (name, n, t)
    assert len(arrays[loop]) == steps * levels, (name, len(arrays[loop]))
w, h, loop, n, t = scene('pod_codex_ask')   # the asking look: pxc_send's waving frames (no copy of the pixels), [0,1,2,3,3] x 2
assert (n, t) == (10, 140) and loop == 'pxc_ask_loop' and (w, h) == scene('pxc_send')[:2], (n, t, loop)
assert re.search(r'ht_pet_scene_t pod_codex_ask = \{\d+,\d+,pxc_send_frames,pxc_ask_loop,10,140,NULL,', src)
sl = arrays[scene('pxc_send')[2]]
assert arrays['pxc_ask_loop'] == [sl[i] for i in (0, 1, 2, 3, 3) * 2], arrays['pxc_ask_loop']
assert arrays['pxc_step_ms'] == [46, 46, 43, 42], arrays['pxc_step_ms']
assert 'ht_pet_t pod_codex_pet = {"codex",44,56,NULL,pxc_loops,pxc_step_ms,&pxc_work,&pxc_listen,&pxc_send,pxc_frames,NULL,0,&pxc_relax,NULL}' in src

for k, v in arrays.items():
    if k.endswith('_pal'):
        assert len(v) <= 256, k
total = sum(len(v) for v in arrays.values())
# 1.32 M before the small pet's WORKING / DONE frames (nothing in main/ reads them) went: 1,165,112. The black twins
# (#4912) add 60,217 elements: their edge patches with their row starts (59,455; 64,435 B) and three black palettes
# (762 entries: the warm ones again and 200 edge colours): 1,225,336 now
assert total <= 1_230_000, total
steps = re.findall(r'\{(\d+),(\d+)\}', re.search(r'pxc_loops\[HT_PET_STATES\]\[HT_PET_STEPS\] = \{(.*?)\};\n', src).group(1))
rows = [steps[24 * i:24 * i + 24] for i in range(4)]
assert len(steps) == 96 and all(p == ('0', '0') for p in rows[1] + rows[2]) and len(set(rows[0])) > 1 < len(set(rows[3])), 'WORKING / DONE rows must be {0,0}'

# bars: inside the bubble (overlay frame 0 at ov_at[0]) at swing max, with the outline's margin
bars = re.search(r'pxc_listen_bars = \{\{(\d+),(\d+),(\d+)\},(\d+),(\d+),(\d+),(\d+),(\d+),', src)
bx, (cy, bw, rad, bmin, swing) = [int(bars[i]) for i in (1, 2, 3)], [int(bars[i]) for i in (4, 5, 6, 7, 8)]
ocols, orows = frames('pxc_listen_ov')[0][:2]
ax, ay = arrays['pxc_listen_ov_at'][0:2]
hmax = bmin + swing + 1
for x in bx:
    assert ax + 2 <= x and x + bw <= ax + ocols - 2, (x, bw, ax, ocols)
assert ay + 2 <= cy - hmax // 2 and cy + hmax // 2 + 1 <= ay + orows - 2, (cy, hmax, ay, orows)

# relax: while the plane is behind the robot (depth < 0) none of its ink lies on the robot's
spec = importlib.util.spec_from_file_location('gen', fw / 'scripts/gen_pro_codex.py')
gen = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gen)
loop, oloop, at = arrays['pxc_relax_loop'], arrays['pxc_relax_ov_loop'], arrays['pxc_relax_ov_at']
behind = [n for n in range(gen.XTHROW + 1, gen.XCATCH) if gen.relax_loop_at((n - gen.XTHROW) / (gen.XCATCH - gen.XTHROW))[2] < 0]
assert len(behind) >= 5, behind
hit = 0
for n in behind:
    robot, plane = ink('pxc_relax', loop[n]), ink('pxc_relax_ov', oloop[n])
    ax, ay = at[2 * n], at[2 * n + 1]
    hit += len(plane)
    assert not any((x + ax, y + ay) in robot for x, y in plane), n
assert hit, 'no plane drawn behind the robot'

# The warm art (small pet, work, send's robot frames: Home and Overview) stays byte-identical (#4912): every pxc_
# array except listen's, relax's, send's plane overlay and the black twins, as measured at 461fcfbc89 (47 arrays).
warm = sorted(k for k in arrays if k.startswith('pxc_') and not k.startswith(('pxc_listen', 'pxc_relax', 'pxc_send_ov'))
              and '_black' not in k)
digest = hashlib.sha256('\n'.join(f'{k}:' + ','.join(map(str, arrays[k])) for k in warm).encode()).hexdigest()
assert digest == '21a0845df32ddffd61816ba5055b370d98bf9ac8f49850a428239f496eb6f832', (len(warm), digest)


def runs(data, at, cols, r, out):
    """Write row r of the pack_rows data (row starts `at`) over `out` (cols * rows), its non-zero indices only."""
    p, x = at[r], 0
    while x < cols:
        skip, n = data[p], data[p + 1]
        for j in range(n):
            if data[p + 2 + j]:
                out[r * cols + x + skip + j] = data[p + 2 + j]
        x += skip + n
        p += 2 + n


def cells_of(name, i):
    """Frame i's palette indices, cols * rows, with its edge patch (7th and 8th fields, when not NULL) written over."""
    cols, rows, _, _, cells, row_at, patch, patch_at = frames(name)[i]
    out = list(arrays[cells]) if row_at == 'NULL' else [0] * (cols * rows)
    for r in range(rows):
        if row_at != 'NULL':
            runs(arrays[cells], arrays[row_at], cols, r, out)
        if patch != 'NULL':
            runs(arrays[patch], arrays[patch_at], cols, r, out)
    return out


def patch_of(name, i):
    """Frame i's edge patch alone (cols * rows, 0 = the cell's own index), or None when it has none."""
    cols, rows, *_, patch, patch_at = frames(name)[i]
    if patch == 'NULL':
        return None
    out = [0] * (cols * rows)
    for r in range(rows):
        runs(arrays[patch], arrays[patch_at], cols, r, out)
    return out


def rgb(p):
    v = ((p << 8) | (p >> 8)) & 0xFFFF
    return ((v >> 11) << 3, ((v >> 5) & 63) << 2, (v & 31) << 3)


def near(name, sources):
    """L1 distance of the emitted colours from the source composited over black and over the warm ground, summed over the
    soft edge (source alpha in [24, 160)) of every frame i whose (cropped, unprepared) source is sources[i]."""
    out = {'black': 0.0, 'warm': 0.0}
    for i, srcim in enumerate(sources):
        if srcim is None:
            continue
        cols, rows, _, pal, *_ = frames(name)[i]
        assert srcim.size == (cols, rows), (name, i, srcim.size, cols, rows)
        pal = arrays[pal]
        for idx, (r, g, b, a) in zip(cells_of(name, i), srcim.get_flattened_data()):
            if 24 <= a < 160:
                assert idx, (name, i)
                got = rgb(pal[idx])
                for ground, gr in (('black', (0, 0, 0)), ('warm', gen.BG)):
                    out[ground] += sum(abs(c - (s * a + q * (255 - a)) / 255) for c, s, q in zip(got, (r, g, b), gr))
    return out


def cropped(raw):
    box = gen.ink_box([gen.prep(f) for f in raw])
    return [f.crop(box) for f in raw]


def overlay_sources(name, raws):
    """Per emitted overlay frame its source: the first raw image (unprepared, canvas-sized) the overlay loop maps there,
    cropped as overlay_shapes crops it."""
    loop, out = arrays[f'{name}_loop'], [None] * len(frames(name))
    for j, im in enumerate(raws):
        b = gen.prep(im).getchannel('A').getbbox()
        if b and out[loop[j]] is None:
            out[loop[j]] = im.crop(b)
    return out


# The art drawn only on black (Talk's listen, the Recap's and the agent room's relax, Talk's paper plane) has its soft
# edge baked over black (PH_AGENT_BG, the Max's ground), not over the warm room ground: no warm rim (#4912).
wave, idle = gen.load('scene/waving', 4), gen.load('scene/idle', 6)
assert len(frames('pxc_listen')) == 4 and len(frames('pxc_relax')) == 4
size, rx, ry = (gen.k(gen.CW), gen.k(gen.CH)), gen.k(gen.RX), gen.k(gen.RY)
c = gen.scene_canvas(size, rx, ry)
gen.listen_bubble(c)
bubble = c.out()
sent = []
for s in range(len(gen.SEND_STEPS)):
    c = gen.scene_canvas(size, rx, ry)
    gen.send_overlay(c, s, len(gen.SEND_STEPS))
    sent.append(c.out())
thrown, out_of = [], gen.Canvas.out      # relax_step's plane, as drawn (and hidden behind the robot) before it is prepared
gen.Canvas.out = lambda self: thrown.append(out_of(self)) or thrown[-1]
for n in range(gen.RELAX_N):
    gen.relax_step(n, wave, idle, gen.k(gen.XROBOT_AT[0]), gen.k(gen.XROBOT_AT[1]))
gen.Canvas.out = out_of
for name, sources in (('pxc_listen', cropped(gen.load('scene/listening', 4))),
                      ('pxc_relax', cropped([wave[1], wave[2], idle[0], idle[1]])),
                      ('pxc_listen_ov', overlay_sources('pxc_listen_ov', [bubble])),
                      ('pxc_send_ov', overlay_sources('pxc_send_ov', sent)),
                      ('pxc_relax_ov', overlay_sources('pxc_relax_ov', thrown))):
    n = near(name, sources)
    assert n['black'] < n['warm'], (name, n)

# The art drawn on warm and black screens (the small pet's rest, work, send and ask) gets a black twin for the black
# ones (#4912): the warm frame's cells and row_at, a black palette (the warm one, edge colours appended), an edge patch.
for warm_name, twin in (('pxc', 'pxc_black'), ('pxc_work', 'pxc_work_black'), ('pxc_send', 'pxc_send_black')):
    assert f'ht_cell_frame_t {twin}_frames[' in src, f'{twin}_frames: no black twin'
    wf, tf = frames(warm_name), frames(twin)
    assert len(tf) == len(wf), (twin, len(tf), len(wf))
    patched = 0
    for k, (w, t) in enumerate(zip(wf, tf)):
        assert [t[f] for f in (0, 1, 2, 4, 5)] == [w[f] for f in (0, 1, 2, 4, 5)], (twin, k, t)
        assert t[3] == f'{twin}_pal', (twin, k, t)
        assert t[6:] in (('NULL', 'NULL'), (f'{twin}_p{k}', f'{twin}_a{k}')), (twin, k, t[6:])
        p = patch_of(twin, k)
        if p is None:
            continue
        patched += 1
        cells, npal = cells_of(warm_name, k), len(arrays[f'{twin}_pal'])
        assert any(p), (twin, k, 'an empty patch is NULL, NULL')
        assert all(not v or (cells[j] and v != cells[j] and v < npal) for j, v in enumerate(p)), (twin, k)   # ink only
    assert 4 * patched >= 3 * len(tf), (twin, patched, len(tf))
    pal = arrays[f'{warm_name}_pal']
    assert arrays[f'{twin}_pal'][:len(pal)] == pal and len(pal) < len(arrays[f'{twin}_pal']) <= 256, twin
    if warm_name != 'pxc':
        line = re.search(rf'static const ht_pet_scene_t {warm_name} = \{{.*?\}};\n', src).group(0)
        assert line.replace(f'{warm_name} =', f'{twin} =').replace(f'{warm_name}_frames', f'{twin}_frames') in src, twin
assert ('const ht_pet_scene_t pod_codex_ask_black = {221,274,pxc_send_black_frames,pxc_ask_loop,10,140,NULL,0,0,'
        'NULL,NULL,NULL,NULL,NULL};') in src
assert ('const ht_pet_t pod_codex_pet_black = {"codex",44,56,NULL,pxc_loops,pxc_step_ms,&pxc_work_black,&pxc_listen,'
        '&pxc_send_black,pxc_black_frames,NULL,0,&pxc_relax,NULL};') in src

# Each twin's soft edge sits nearer the source over black; each warm set's stays nearer the source over the warm ground.
# The small pet's 12 played pack frames de-duplicate to 10: each emitted frame's source is the first step pxc_loops
# shows it at (uncropped, as baked).
small = [None] * len(frames('pxc'))
for step, (f, _) in zip((s for row in gen.small_loops()[0] for s in row), steps):   # steps: pxc_loops, above
    if step and small[int(f)] is None:
        small[int(f)] = Image.open(gen.HD / 'small' / step[0] / f'{step[1]:02d}.png').convert('RGBA')
assert len(gen.small_used()) == 12 and len(small) == 10 and all(small), small
for warm_name, twin, sources in (('pxc', 'pxc_black', small),
                                 ('pxc_work', 'pxc_work_black', cropped(gen.load('scene/running', 6))),
                                 ('pxc_send', 'pxc_send_black', cropped(gen.load('scene/waving', 4)))):
    n = near(twin, sources)
    assert n['black'] < n['warm'], (twin, n)
    n = near(warm_name, sources)
    assert n['warm'] < n['black'], (warm_name, n)
print(f'ok: {total} array elements, {len(behind)} behind-steps checked')

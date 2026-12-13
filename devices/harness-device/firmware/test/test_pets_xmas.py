#!/usr/bin/env python3
"""The Christmas pets (#5142, #5140's look A): scripts/gen_pets.py writes main/ui/habitat/pets_xmas.c beside pets.c,
a twin of today's Claude and Codex (ht_pets_xmas[]) with a Santa hat, Claude's chef and builder hats turned Santa's,
a gift in the relaxing scene and snow, on today's frames, steps and timing.

Reads the generated C only (no compiler, no Pillow), so it runs in firmware-checks; `gen_pets.py --check` needs
Pillow and runs when it is installed (test/run.sh runs it too).
"""
import hashlib
import re
import subprocess
import sys
import unittest
from pathlib import Path

FW = Path(__file__).resolve().parent.parent
HABITAT = FW / 'main/ui/habitat'
GEN = FW / 'scripts/gen_pets.py'
XMAS_C = HABITAT / 'pets_xmas.c'
XMAS_H = HABITAT / 'pets_xmas.h'
PETS_C_SHA256 = 'c2572668ff084a0d6d3ec7cddd8aa70449bffb8258ddc60ee1128086e30545f5'


def panel(hex_rgb):
    """RGB565 in panel order, as the generated palettes hold it."""
    r, g, b = (hex_rgb >> 16) & 255, (hex_rgb >> 8) & 255, hex_rgb & 255
    v = ((r & 0xF8) << 8) | ((g & 0xFC) << 3) | (b >> 3)
    return ((v << 8) | (v >> 8)) & 0xFFFF


RED, RED_D, WHITE, GREEN, GREEN_D = map(panel, (0xD42F2F, 0x9A1D22, 0xF6F3EE, 0x2F9A4E, 0x1F6E37))


def rgb8(p):
    """A panel-order RGB565 value as 8-bit RGB."""
    v = ((p >> 8) | (p << 8)) & 0xFFFF
    r, g, b = v >> 11, (v >> 5) & 63, v & 31
    return r * 255 // 31, g * 255 // 63, b * 255 // 31


# ---- a reader for the generated C: every definition is one line ----
DEF = re.compile(r'^(?:static )?const (\w+) (\w+)((?:\[[^\]]*\])*) = (.*);$')
TOKEN = re.compile(r'"[^"]*"|[{}]|[^{},\s]+')


def parse_init(text):
    toks = TOKEN.findall(text)
    at = 0

    def value():
        nonlocal at
        t = toks[at]
        at += 1
        if t == '{':
            out = []
            while toks[at] != '}':
                out.append(value())
                if toks[at] == ',':
                    at += 1
            at += 1
            return out
        if t.startswith('"'):
            return t[1:-1]
        if t == 'NULL':
            return None
        if re.fullmatch(r'-?\d+', t):
            return int(t)
        if re.fullmatch(r'-?[\d.]+f', t):
            return float(t[:-1])
        return t                                   # a name, or &name

    v = value()
    return v


class CFile:
    def __init__(self, path):
        self.defs = {}
        for line in Path(path).read_text().splitlines():
            m = DEF.match(line)
            if m:
                kind, name, dims, body = m.groups()
                self.defs[name] = (kind, parse_init(body) if body.startswith('{') else parse_init(body))

    def get(self, ref):
        if ref is None:
            return None
        return self.defs[ref.lstrip('&')][1]

    def frame(self, f):
        """A cell frame as (cols, rows, cell, [panel RGB565 per cell, None where transparent])."""
        cols, rows, cell, pal, cells, row_at = f
        pal, cells = self.get(pal), self.get(cells)
        if row_at is None:
            grid = cells
        else:
            grid = []
            for r, start in enumerate(self.get(row_at)):
                i, row = start, []
                while len(row) < cols:
                    skip, count = cells[i], cells[i + 1]
                    row += [0] * skip + cells[i + 2:i + 2 + count]
                    i += 2 + count
                assert len(row) == cols, (r, len(row), cols)
                grid += row
        return cols, rows, cell, [pal[k] if k else None for k in grid]

    def frames(self, ref):
        return [self.frame(f) for f in self.get(ref)]


PET_FIELDS = ('engine', 'w', 'h', 'frames', 'loops', 'step_ms', 'working', 'listening', 'sending', 'cells', 'alert',
              'steps', 'relaxing', 'working_alt')
SCENE_FIELDS = ('w', 'h', 'frames', 'loop', 'steps', 'step_ms', 'overlay', 'dx', 'dy', 'bars', 'waves', 'step_dy',
                'count_at', 'shapes')
SLOTS = ('working', 'listening', 'sending', 'alert', 'relaxing', 'working_alt')
# Codex's relaxing plane laps behind the robot from the step after the throw to half its lap (gen_pets.py
# relax_loop_at: depth sin(pi + 2 pi k) < 0, k = (step - 3) / 16), steps 4-11.
BEHIND = range(4, 12)


def pets(c, table):
    return {p[0]: dict(zip(PET_FIELDS, p)) for p in c.get(table)}


def scene(c, ref):
    return None if ref is None else dict(zip(SCENE_FIELDS, c.get(ref)))


def origin(sc):
    """focus.c scene_origin without the slot's bias (the same for a scene and its twin)."""
    return (466 - sc['w']) // 2 + sc['dx'], 233 - sc['h'] // 2 + sc['dy']


def uses(frame, colour):
    return colour in frame[3]


def blobs(cols, rows, px, colour):
    """The 4-connected pieces of one colour in a frame's cells, each a list of cell indices."""
    seen, out = set(), []
    for i, p in enumerate(px):
        if p != colour or i in seen:
            continue
        seen.add(i)
        todo, blob = [i], []
        while todo:
            j = todo.pop()
            blob.append(j)
            x, y = j % cols, j // cols
            for nx, ny in ((x + 1, y), (x - 1, y), (x, y + 1), (x, y - 1)):
                k = ny * cols + nx
                if 0 <= nx < cols and 0 <= ny < rows and k not in seen and px[k] == colour:
                    seen.add(k)
                    todo.append(k)
        out.append(blob)
    return out


def overlay_ink(c, sc, i):
    """A scene's overlay at step i as {glass (x, y): panel colour}, from the scene's origin."""
    ov = c.get(sc['overlay'])
    cols, _, cell, px = c.frames(ov[0])[c.get(ov[1])[i]]
    (ax, ay), (ox, oy) = c.get(ov[2])[i], origin(sc)
    return {(ox + ax + j % cols * cell + a, oy + ay + j // cols * cell + b): p
            for j, p in enumerate(px) if p is not None for a in range(cell) for b in range(cell)}


def todays_mask(frame, xcols, pad):
    """Today's frame's ink as cell indices of its twin (xcols wide), the twin grown by pad (left, top)."""
    cols, _, _, px = frame
    return {(i // cols + pad[1]) * xcols + i % cols + pad[0] for i, p in enumerate(px) if p is not None}


def snow(xframe, mask):
    """The twin frame's snow: white 8-connected pieces wholly off today's ink (`mask`) that touch no red, as cell
    indices. A hat's brim, band or pompom touches its red; a flake against the pet or the hat is not counted."""
    cols, rows, _, px = xframe
    out, seen = set(), set()
    for i, p in enumerate(px):
        if p != WHITE or i in seen:
            continue
        seen.add(i)
        todo, piece, red = [i], [], False
        while todo:
            j = todo.pop()
            piece.append(j)
            x, y = j % cols, j // cols
            for nx in (x - 1, x, x + 1):
                for ny in (y - 1, y, y + 1):
                    k = ny * cols + nx
                    if not (0 <= nx < cols and 0 <= ny < rows) or k in seen:
                        continue
                    red |= px[k] in (RED, RED_D)
                    if px[k] == WHITE:
                        seen.add(k)
                        todo.append(k)
        if not red and not mask & set(piece):
            out.update(piece)
    return out


class ChristmasPets(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.today = CFile(HABITAT / 'pets.c')
        cls.pets = pets(cls.today, 'ht_pets')
        cls.xmas = CFile(XMAS_C) if XMAS_C.exists() else None
        cls.xpets = pets(cls.xmas, 'ht_pets_xmas') if cls.xmas and 'ht_pets_xmas' in cls.xmas.defs else {}

    def need_xmas(self):
        self.assertTrue(XMAS_C.exists(), f'{XMAS_C.name} is not generated')
        self.assertTrue(self.xpets, f'{XMAS_C.name} defines no ht_pets_xmas[]')

    def pairs(self):
        """(engine, slot, today's scene, its twin) for every scene of Claude and Codex."""
        for engine in ('claude', 'codex'):
            for slot in SLOTS:
                yield engine, slot, scene(self.today, self.pets[engine][slot]), scene(self.xmas, self.xpets[engine][slot])

    def test_a_twin_for_claude_and_codex_only(self):
        self.need_xmas()
        self.assertEqual(list(self.xpets), ['claude', 'codex'])           # Fo and Muse have none
        self.assertEqual(self.xmas.get('ht_pets_xmas_count'), 2)
        header = XMAS_H.read_text() if XMAS_H.exists() else ''
        self.assertRegex(header, r'extern const ht_pet_t ht_pets_xmas\[\];')
        self.assertRegex(header, r'extern const unsigned ht_pets_xmas_count;')
        self.assertIn('#include "pets_xmas.h"', XMAS_C.read_text())

    def test_small_pet_keeps_its_loops_and_timing(self):
        self.need_xmas()
        for engine in ('claude', 'codex'):
            p, x = self.pets[engine], self.xpets[engine]
            self.assertIsNone(x['frames'], engine)
            self.assertEqual(x['steps'], p['steps'], engine)
            self.assertEqual(self.xmas.get(x['loops']), self.today.get(p['loops']), engine)
            self.assertEqual(self.xmas.get(x['step_ms']), self.today.get(p['step_ms']), engine)
            old, new = self.today.frames(p['cells']), self.xmas.frames(x['cells'])
            self.assertEqual(len(new), len(old), engine)
            # One size for every frame of the pet (focus.c centres them by the loop's first frame), never smaller,
            # and the registry's 1x size is that size's half, as today's.
            sizes = {(f[0], f[1], f[2]) for f in new}
            self.assertEqual(len(sizes), 1, (engine, sizes))
            cols, rows, cell = sizes.pop()
            self.assertGreaterEqual(cols, old[0][0], engine)
            self.assertGreater(rows, old[0][1], f'{engine}: no room above the pet for its Santa hat')
            self.assertEqual((x['w'], x['h']), ((cols * cell * 4 + 7) // 8, (rows * cell * 4 + 7) // 8), engine)

    def test_every_scene_has_a_twin_with_its_steps_timing_and_place(self):
        self.need_xmas()
        for engine, slot, sc, xs in self.pairs():
            where = f'{engine} {slot}'
            self.assertEqual(sc is None, xs is None, where)
            if sc is None:
                continue
            for field in ('steps', 'step_ms'):
                self.assertEqual(xs[field], sc[field], f'{where}: {field}')
            for field in ('loop', 'step_dy'):
                self.assertEqual(self.xmas.get(xs[field]), self.today.get(sc[field]), f'{where}: {field}')
            if slot == 'alert':                         # no frames of its own: placed from the working scene's origin
                self.assertIsNone(xs['frames'], where)
                work, xwork = scene(self.today, self.pets[engine]['working']), scene(self.xmas, self.xpets[engine]['working'])
                pad = tuple(a - b for a, b in zip(origin(work), origin(xwork)))
            else:
                old, new = self.today.frames(sc['frames']), self.xmas.frames(xs['frames'])
                self.assertEqual(len(new), len(old), f'{where}: frame count')
                pad = tuple(a - b for a, b in zip(origin(sc), origin(xs)))
                # The pet stays where it is on the glass: the twin's frame only grows (room for the hat or the gift).
                self.assertGreaterEqual(min(pad), 0, f'{where}: pad {pad}')
                self.assertGreater(pad[1], 0, f'{where}: no room above the pet for its Santa hat or pompom')
                self.assertGreaterEqual(xs['w'], sc['w'] + pad[0], where)
                self.assertGreaterEqual(xs['h'], sc['h'] + pad[1], where)
                for f in new:
                    self.assertEqual((f[0], f[1]), (xs['w'], xs['h']), where)
            self.assert_moved(where, sc, xs, pad)

    def assert_moved(self, where, sc, xs, pad):
        """What is drawn after the frame (props, bubbles, bars, waves, balls) is today's, at today's glass place."""
        self.assertEqual(sc['overlay'] is None, xs['overlay'] is None, where)
        if where == 'codex relaxing':
            # The plane is cut by the robot while it laps behind it: the twin's by the dressed robot, hat and all.
            # So at every step it is today's plane at today's place, less what the hat hides, and only behind.
            for i in range(xs['steps']):
                old, new = overlay_ink(self.today, sc, i), overlay_ink(self.xmas, xs, i)
                self.assertLessEqual(new.items(), old.items(), f'{where} step {i}: plane not today\'s')
                if old.keys() - new.keys():
                    self.assertIn(i, BEHIND, f'{where} step {i}: plane cut while in front')
        elif sc['overlay']:
            ov, xov = self.today.get(sc['overlay']), self.xmas.get(xs['overlay'])
            self.assertEqual(self.xmas.get(xov[1]), self.today.get(ov[1]), f'{where}: overlay loop')
            self.assertEqual(self.xmas.frames(xov[0]), self.today.frames(ov[0]), f'{where}: overlay frames')
            for (x, y), (xx, xy) in zip(self.today.get(ov[2]), self.xmas.get(xov[2])):
                want = [(x + pad[0], y + pad[1])] + ([(0, 0)] if (x, y) == (0, 0) else [])
                self.assertIn((xx, xy), want, f'{where}: overlay at')
        if sc['count_at']:
            for (x, y), (xx, xy) in zip(self.today.get(sc['count_at']), self.xmas.get(xs['count_at'])):
                self.assertEqual((xx, xy), (x + pad[0], y + pad[1]) if (x, y) != (0, 0) else (0, 0), f'{where}: count_at')
        for field in ('bars', 'waves', 'shapes'):
            self.assertEqual(sc[field] is None, xs[field] is None, f'{where}: {field}')
        if sc['bars']:
            b, xb = self.today.get(sc['bars']), self.xmas.get(xs['bars'])
            self.assertEqual(xb, [[x + pad[0] for x in b[0]], b[1] + pad[1]] + b[2:], f'{where}: bars')
        if sc['waves']:
            w, xw = self.today.get(sc['waves']), self.xmas.get(xs['waves'])
            self.assertEqual(xw, [w[0] + 16 * pad[0], w[1] + 16 * pad[1]] + w[2:], f'{where}: waves')
        if sc['shapes']:
            s, xsh = self.today.get(sc['shapes']), self.xmas.get(xs['shapes'])
            self.assertEqual(xsh[0], s[0], where)
            moved = [[r[0] + 16 * pad[0], r[1] + 16 * pad[1]] + r[2:] for r in self.today.get(s[1])]
            self.assertEqual(self.xmas.get(xsh[1]), moved, f'{where}: shapes')

    def scene_frames(self):
        """(where, today's scene, its twin, pad, today's frames, the twin's) for every scene with frames of its own."""
        for engine, slot, sc, xs in self.pairs():
            if sc and sc['frames']:
                pad = tuple(a - b for a, b in zip(origin(sc), origin(xs)))
                yield f'{engine} {slot}', sc, xs, pad, self.today.frames(sc['frames']), self.xmas.frames(xs['frames'])

    def test_todays_ink_stays_put_and_only_look_a_is_new(self):
        """Every pixel of today's frame is inked at its glass place in the twin (a hat may cover it), and every pixel
        the twin adds is one of look A's five colours."""
        self.need_xmas()
        look_a = {RED, RED_D, WHITE, GREEN, GREEN_D}
        for where, _, _, pad, old, new in self.scene_frames():
            for k, (f, xf) in enumerate(zip(old, new)):
                cols, mask = xf[0], todays_mask(f, xf[0], pad)
                lost = sorted((i % cols, i // cols) for i in mask if xf[3][i] is None)
                self.assertFalse(lost, f'{where} {k}: today\'s ink missing in the twin at {lost[:5]}')
                odd = {xf[3][i] for i, p in enumerate(xf[3]) if p is not None and i not in mask} - look_a
                self.assertFalse(odd, f'{where} {k}: new pixels in colours {sorted(map(rgb8, odd))[:5]}')

    def test_snow_stays_put_from_pose_to_pose(self):
        """A scene's flakes are at one moment for all its frames: a flake in one pose is in every pose at the same
        place, or behind the pet there (that pose has ink at each of its pixels). A frame moves by its step's dy
        as a whole, snow with it, so the frames are compared in their own coordinates."""
        self.need_xmas()
        moved = []
        for where, _, _, pad, old, new in self.scene_frames():
            for j, (f, xf) in enumerate(zip(old, new)):
                flakes = snow(xf, todays_mask(f, xf[0], pad))
                for k, other in enumerate(new):
                    gone = sorted(i for i in flakes if other[3][i] is None)
                    if gone:
                        moved.append(f'{where}: pose {j}\'s snow is bare in pose {k} at '
                                     f'{[(i % xf[0], i // xf[0]) for i in gone[:3]]} ({len(gone)} px)')
        if moved:
            self.fail(f'snow that moves between poses, {len(moved)} pairs:\n' + '\n'.join(moved[:12]))

    def test_no_snow_under_an_overlay(self):
        """No flake where the scene's overlay (a prop, a bubble, a plane) inks at the same step: drawn after the frame
        it would hide the flake, drawn before it (Codex's listening bubble) the flake would sit on it."""
        self.need_xmas()
        clash = []
        for where, sc, xs, pad, old, new in self.scene_frames():
            if not xs['overlay']:
                continue
            ov = self.xmas.get(xs['overlay'])
            oframes, oloop, oat = self.xmas.frames(ov[0]), self.xmas.get(ov[1]), self.xmas.get(ov[2])
            dys = self.xmas.get(xs['step_dy']) if xs['step_dy'] else [0] * len(oloop)
            for i, (k, (ax, ay), dy) in enumerate(zip(self.xmas.get(xs['loop']), oat, dys)):
                cols = new[k][0]
                flakes = {(j % cols, j // cols + dy) for j in snow(new[k], todays_mask(old[k], cols, pad))}
                ocols, _, cell, opx = oframes[oloop[i]]
                ink = {(ax + j % ocols * cell + a, ay + j // ocols * cell + b)
                       for j, p in enumerate(opx) if p is not None for a in range(cell) for b in range(cell)}
                if flakes & ink:
                    clash.append(f'{where} step {i}: {len(flakes & ink)} px at {sorted(flakes & ink)[:3]}')
                    break                                       # one step per scene says enough
        if clash:
            self.fail('snow under an overlay:\n' + '\n'.join(clash))

    def test_codex_plane_behind_the_robot_is_behind_its_hat(self):
        """Codex's relaxing plane, while it laps behind the robot (BEHIND), is cut where the robot is: the dressed
        robot, so it never covers the hat (or anything else of look A) there."""
        self.need_xmas()
        xs = scene(self.xmas, self.xpets['codex']['relaxing'])
        frames, loop = self.xmas.frames(xs['frames']), self.xmas.get(xs['loop'])
        ov = self.xmas.get(xs['overlay'])
        oframes, oloop, oat = self.xmas.frames(ov[0]), self.xmas.get(ov[1]), self.xmas.get(ov[2])
        look_a = {RED, RED_D, WHITE, GREEN, GREEN_D}
        over = []
        for step in BEHIND:
            cols, rows, _, px = frames[loop[step]]
            ocols, _, cell, opx = oframes[oloop[step]]
            ax, ay = oat[step]
            on = [(x, y) for j, p in enumerate(opx) if p is not None
                  for x, y in [(ax + j % ocols * cell, ay + j // ocols * cell)]
                  if 0 <= x < cols and 0 <= y < rows and px[y * cols + x] in look_a]
            if on:
                over.append(f'step {step}: {len(on)} px at {on[:3]}')
        self.assertFalse(over, 'the plane behind the robot covers look A:\n' + '\n'.join(over))

    def all_frames(self):
        """(where, today's frame, its twin) for every pet frame: the small pets' and the scenes' own."""
        for engine in ('claude', 'codex'):
            for k, (f, xf) in enumerate(zip(self.today.frames(self.pets[engine]['cells']),
                                            self.xmas.frames(self.xpets[engine]['cells']))):
                yield f'{engine} small {k}', f, xf
        for engine, slot, sc, xs in self.pairs():
            if sc and sc['frames']:
                for k, (f, xf) in enumerate(zip(self.today.frames(sc['frames']), self.xmas.frames(xs['frames']))):
                    yield f'{engine} {slot} {k}', f, xf

    def test_every_frame_is_dressed_in_the_red(self):
        self.need_xmas()
        n = 0
        for where, f, xf in self.all_frames():
            self.assertNotEqual(xf, f, where)
            self.assertTrue(uses(xf, RED), f'{where}: no #D42F2F')
            n += 1
        self.assertGreater(n, 40)

    def test_chef_and_builder_hats_turn_santa_without_a_second_hat(self):
        self.need_xmas()
        claude, xclaude = self.pets['claude'], self.xpets['claude']

        def chef(p):
            r, g, b = rgb8(p)
            return min(r, g, b) >= 150 and max(r, g, b) - min(r, g, b) <= 50

        def hard_hat(p):
            r, g, b = rgb8(p)
            return r >= 170 and g >= 100 and b <= 130 and g - b >= 60

        for slot, is_hat in (('working', chef), ('working_alt', hard_hat)):
            sc, xs = scene(self.today, claude[slot]), scene(self.xmas, xclaude[slot])
            # The frame grows by the pompom alone: up, no wider, nothing stacked beside or below the hat.
            pad = tuple(a - b for a, b in zip(origin(sc), origin(xs)))
            self.assertEqual((xs['w'], xs['h'] - pad[1], pad[0]), (sc['w'], sc['h'], 0), slot)
            for k, (f, xf) in enumerate(zip(self.today.frames(sc['frames']), self.xmas.frames(xs['frames']))):
                cols, rows, _, px = f
                xpx = xf[3]

                def at(i):                      # today's cell i in the Christmas frame
                    return (i // cols + pad[1]) * cols + i % cols
                hat = [i for i, p in enumerate(px) if p is not None and i // cols < rows // 2 and is_hat(p)]
                self.assertGreater(len(hat), 200, f'{slot} {k}: no hat found')
                santa = sum(xpx[at(i)] in (RED, RED_D, WHITE) for i in hat)
                self.assertGreaterEqual(santa, 0.95 * len(hat), f'{slot} {k}: {santa} of {len(hat)} hat pixels Santa\'s')
                top, x0, x1 = min(i // cols for i in hat), min(i % cols for i in hat), max(i % cols for i in hat)
                reds = [i for i, p in enumerate(xpx) if p in (RED, RED_D)]
                self.assertTrue(reds, f'{slot} {k}')
                outside = [i for i in reds if i // cols < top + pad[1] or not x0 - 2 <= i % cols <= x1 + 2]
                self.assertFalse(outside, f'{slot} {k}: red outside the hat at {[(i % cols, i // cols) for i in outside[:5]]}')
                # Above the hat's top only the pompom: white, over the hat's middle.
                above = [i for i, p in enumerate(xpx[:pad[1] * cols]) if p is not None]
                self.assertTrue(above, f'{slot} {k}: nothing above the hat')
                self.assertTrue(all(xpx[i] == WHITE and x0 <= i % cols <= x1 for i in above), f'{slot} {k}: above the hat')

    def test_no_white_shape_is_cut_by_the_frame_edge(self):
        """A pompom, brim or band is whole: a frame is cut to its ink, so one may touch the edge at a point of its
        round, never lie along it. A white blob bigger than a snowflake (flakes are cut by the edge and may be: at most
        12 cells of 2 px) whose edge row or column runs over two thirds of its span there was cut off."""
        self.need_xmas()
        cut = []
        for where, _, xf in self.all_frames():
            cols, rows, _, px = xf
            for blob in blobs(cols, rows, px, WHITE):
                if len(blob) <= 48:
                    continue
                xs, ys = [i % cols for i in blob], [i // cols for i in blob]
                for edge, on, span in (('top', [y == 0 for y in ys], max(xs) - min(xs) + 1),
                                       ('bottom', [y == rows - 1 for y in ys], max(xs) - min(xs) + 1),
                                       ('left', [x == 0 for x in xs], max(ys) - min(ys) + 1),
                                       ('right', [x == cols - 1 for x in xs], max(ys) - min(ys) + 1)):
                    if 3 * sum(on) > 2 * span:
                        cut.append(f'{where}: ({min(xs)},{min(ys)})-({max(xs)},{max(ys)}) by the {edge} edge, '
                                   f'{sum(on)} of {span} px along it')
        self.assertFalse(cut, 'white shapes cut by the frame edge:\n' + '\n'.join(cut))

    def test_only_the_relaxing_scene_holds_the_gift(self):
        self.need_xmas()
        for where, _, xf in self.all_frames():
            green = uses(xf, GREEN) or uses(xf, GREEN_D)
            self.assertEqual(green, ' relaxing ' in where + ' ', where)

    def test_pets_c_is_unchanged(self):
        # pets.c as it was before the twins (14d53a2001): the Christmas work writes pets_xmas.c and never today's file.
        digest = hashlib.sha256((HABITAT / 'pets.c').read_bytes()).hexdigest()
        self.assertEqual(digest, PETS_C_SHA256, 'pets.c changed')

    def test_generator_checks_both_files(self):
        self.assertTrue("'pets_xmas.c'" in GEN.read_text(), 'gen_pets.py does not write pets_xmas.c')
        try:
            import PIL  # noqa: F401
        except ImportError:
            self.skipTest('Pillow is not installed: test/run.sh runs gen_pets.py --check')
        run = subprocess.run([sys.executable, str(GEN), '--check'], capture_output=True, text=True)
        self.assertEqual(run.returncode, 0, run.stderr)


if __name__ == '__main__':
    unittest.main(verbosity=2)

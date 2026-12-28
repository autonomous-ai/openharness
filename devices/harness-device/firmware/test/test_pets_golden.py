#!/usr/bin/env python3
"""Goldens of the round dial's Claude and Codex pets (#5142), as scripts/gen_pets.py writes them into pets.c.

Every frame the pets draw (the small pet's cells, each scene's frames and each scene's overlay frames, the alert
bubble included) is decoded and hashed with its size, keyed `today/engine/scene/frame`. The default run checks those
hashes against goldens/dial_pets.json and names each changed, missing or extra key; `--record` rewrites the file and is
the only thing that writes it. Reads the generated C only (no compiler, no Pillow), so it runs in firmware-checks.
"""
import hashlib
import json
import re
import sys
import unittest
from pathlib import Path

BASELINE = Path(__file__).resolve().parent / 'goldens/dial_pets.json'
PETS_C = Path(__file__).resolve().parent.parent / 'main/ui/habitat/pets.c'
# The whole file: Muse's and Fo's art and every pet's timing too, which the frames below leave out. CI has no Pillow for
# gen_pets.py --check here; a pet changed on purpose changes this line in the same pull request.
PETS_C_SHA256 = 'c2572668ff084a0d6d3ec7cddd8aa70449bffb8258ddc60ee1128086e30545f5'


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


def pets(c, table):
    return {p[0]: dict(zip(PET_FIELDS, p)) for p in c.get(table)}


def scene(c, ref):
    return None if ref is None else dict(zip(SCENE_FIELDS, c.get(ref)))


def digest(frame):
    """The frame's size and a hash of its pixels: RGB565 in panel order, with a flag for a transparent cell."""
    cols, rows, cell, px = frame
    h = hashlib.sha256(f'{cols}x{rows}@{cell}'.encode())
    for p in px:
        h.update(b'\0\0\0' if p is None else b'\1' + p.to_bytes(2, 'big'))
    return f'{cols}x{rows}@{cell} {h.hexdigest()[:20]}'


def goldens():
    out = {}
    c = CFile(PETS_C)
    table = pets(c, 'ht_pets')
    for engine in ('claude', 'codex'):
        pet = table[engine]
        groups = [('small', pet['cells'])]
        for slot in SLOTS:
            sc = scene(c, pet[slot])
            if sc is None:
                continue
            if sc['frames']:
                groups.append((slot, sc['frames']))
            if sc['overlay']:
                groups.append((f'{slot}.overlay', c.get(sc['overlay'])[0]))
        for group, ref in groups:
            for k, frame in enumerate(c.frames(ref)):
                out[f'today/{engine}/{group}/{k}'] = digest(frame)
    return out


class PetGoldens(unittest.TestCase):
    def test_pets_c_is_unchanged(self):
        self.assertEqual(hashlib.sha256(PETS_C.read_bytes()).hexdigest(), PETS_C_SHA256)

    def test_every_frame_matches_its_golden(self):
        self.assertTrue(BASELINE.exists(), f'no baseline: run {Path(__file__).name} --record')
        want, got = json.loads(BASELINE.read_text()), goldens()
        problems = [f'changed {k}: {want[k]} -> {got[k]}' for k in sorted(want.keys() & got.keys()) if want[k] != got[k]]
        problems += [f'missing {k}' for k in sorted(want.keys() - got.keys())]
        problems += [f'extra {k}' for k in sorted(got.keys() - want.keys())]
        self.assertFalse(problems, f'{len(problems)} pet frames differ from {BASELINE.name} (--record to accept):\n'
                         + '\n'.join(problems))


if __name__ == '__main__':
    if sys.argv[1:] == ['--record']:
        BASELINE.parent.mkdir(exist_ok=True)
        g = goldens()
        BASELINE.write_text(json.dumps(g, indent=1, sort_keys=True) + '\n')
        print(f'recorded {len(g)} pet frames in {BASELINE}')
    else:
        unittest.main(verbosity=2)

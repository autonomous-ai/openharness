#!/usr/bin/env python3
"""Goldens of the round dial's Claude and Codex pets (#5142): today's (pets.c) and the Christmas twins (pets_xmas.c).

Every frame the pets draw (the small pet's cells, each scene's frames and each scene's overlay frames, the alert
bubble included) is decoded with test_pets_xmas.py's reader and hashed with its size, keyed
`set/engine/scene/frame`. The default run checks those hashes against goldens/dial_pets.json and names each changed,
missing or extra key; `--record` rewrites the file and is the only thing that writes it. Reads the generated C only (no
compiler, no Pillow), so it runs in firmware-checks.
"""
import hashlib
import json
import sys
import unittest
from pathlib import Path

from test_pets_xmas import HABITAT, SLOTS, CFile, pets, scene

BASELINE = Path(__file__).resolve().parent / 'goldens/dial_pets.json'
SETS = (('today', 'pets.c', 'ht_pets'), ('xmas', 'pets_xmas.c', 'ht_pets_xmas'))


def digest(frame):
    """The frame's size and a hash of its pixels: RGB565 in panel order, with a flag for a transparent cell."""
    cols, rows, cell, px = frame
    h = hashlib.sha256(f'{cols}x{rows}@{cell}'.encode())
    for p in px:
        h.update(b'\0\0\0' if p is None else b'\1' + p.to_bytes(2, 'big'))
    return f'{cols}x{rows}@{cell} {h.hexdigest()[:20]}'


def goldens():
    out = {}
    for name, path, table in SETS:
        c = CFile(HABITAT / path)
        table = pets(c, table)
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
                    out[f'{name}/{engine}/{group}/{k}'] = digest(frame)
    return out


class PetGoldens(unittest.TestCase):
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

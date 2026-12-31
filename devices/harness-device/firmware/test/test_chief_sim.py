#!/usr/bin/env python3
"""Chief on the round dial, through chief_sim: the Pro's own files at this glass, by touch, clock and picture.
usage: test_chief_sim.py <chief_sim>"""
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SIM = sys.argv.pop(1)
SIDE, MIDDLE = 466, 233
NIGHT = (0, 4, 8)   # 0x03060B as the glass has it


class Dial:
    def __init__(self, ready=True):
        self.sim = subprocess.Popen([SIM], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
        self('link 1')
        if ready:
            self('chief 1')

    def __call__(self, line):
        """One command; what the dial shows after it, and what it asked of the app meanwhile."""
        self.sim.stdin.write(line + '\n')
        self.sim.stdin.flush()
        told = self.sim.stdout.readline()
        assert told, f'the sim died of: {line}'
        self.now = json.loads(told)
        return self.now

    def tap(self, x=MIDDLE, y=MIDDLE):
        self('wait 1000')   # else it is the second of two quick ones
        self(f'down {x} {y}')
        self('wait 40')
        return self(f'up {x} {y}')

    def stroke(self, x0, y0, x1, y1):
        self(f'down {x0} {y0}')
        for i in range(1, 6):
            self('wait 16')
            self(f'move {x0 + (x1 - x0) * i // 5} {y0 + (y1 - y0) * i // 5}')
        return self(f'up {x1} {y1}')

    def picture(self):
        with tempfile.TemporaryDirectory() as d:
            self(f'picture {d}/p.ppm')
            data = (Path(d) / 'p.ppm').read_bytes()
        head = b'P6\n466 466\n255\n'
        assert data.startswith(head) and len(data) == len(head) + 3 * SIDE * SIDE
        px = data[len(head):]
        return [tuple(px[i:i + 3]) for i in range(0, len(px), 3)]

    def close(self):
        self.sim.stdin.close()
        self.sim.stdout.close()
        return self.sim.wait(10)


def said(now):
    return [(a['fx'], a['agent'], a['row']) for a in now['asked']]


class Chief(unittest.TestCase):
    def setUp(self):
        self.dials = []

    def tearDown(self):
        for d in self.dials:
            self.assertEqual(d.close(), 0)

    def dial(self, **how):
        self.dials.append(Dial(**how))
        return self.dials[-1]

    def test_the_picture_is_round(self):
        px = self.dial().picture()
        for y in range(SIDE):
            for x in range(SIDE):
                out = (2 * x + 1 - SIDE) ** 2 + (2 * y + 1 - SIDE) ** 2 > SIDE ** 2
                if out:
                    self.assertEqual(px[y * SIDE + x], (0, 0, 0))
        self.assertEqual(px[MIDDLE * SIDE + 2], NIGHT)

    def test_the_panel_has_the_high_byte_first(self):
        # 0x03060B is 0x0021 on the glass: the Pro's panel has 21 00 for it, this one 00 21.
        self.assertEqual(self.dial()('wait 0')['corner'], '0021')

    def test_the_light(self):
        d = self.dial()
        self.assertEqual(d.now['screen'], 'chief')
        rest = d.picture()
        self.assertGreater(sum(p != NIGHT and p != (0, 0, 0) for p in rest), 5000)
        self.assertEqual(said(d.tap()), [('chief', '', 'talk'), ('voice.begin', '@chief', '')])
        self.assertEqual(d.now['screen'], 'listen')
        d('hears 80')
        d('wait 500')
        self.assertGreater(sum(map(sum, d.picture())), 2 * sum(map(sum, rest)))   # it is bright while they talk
        self.assertEqual(said(d('said')), [('voice.end', '@chief', '')])
        d('wait 500')
        d('speaks 60')
        self.assertEqual(said(d.tap()), [('chief', '', 'stop')])

    def test_nobody_there(self):
        d = self.dial(ready=False)
        self.assertEqual(d.now['screen'], 'off')
        self.assertEqual(said(d.tap()), [])
        self.assertEqual(d.now['screen'], 'off')

    def test_the_light_goes_when_chief_does(self):
        d = self.dial()
        d.tap()
        self.assertEqual(d('chief 0')['screen'], 'off')

    def test_three_screens_side_by_side(self):
        d = self.dial()
        self.assertEqual(d.stroke(380, MIDDLE, 120, MIDDLE)['screen'], 'live')
        d('wait 1000')
        self.assertEqual(d.stroke(120, MIDDLE, 380, MIDDLE)['screen'], 'chief')
        d('wait 1000')
        self.assertEqual(d.stroke(120, MIDDLE, 380, MIDDLE)['screen'], 'decisions')
        d('wait 1000')
        self.assertEqual(d('button')['screen'], 'chief')

    def test_live_goes_page_by_page(self):
        d = self.dial()
        d('apps harness:Harness:13')
        d('agents ' + ' '.join(f'a{i:02}:claude:harness' for i in range(13)))
        d.stroke(380, MIDDLE, 120, MIDDLE)
        d('wait 1000')
        seen = []
        for _ in range(4):
            seen.append(d.now['page'])
            d.stroke(MIDDLE, 330, MIDDLE, 180)
            d('wait 1000')
        self.assertEqual(seen, [0, 1, 2, 2])
        self.assertEqual(d('news a00 a05')['news'], 2)

    def test_decisions_one_by_one(self):
        d = self.dial()
        d.stroke(120, MIDDLE, 380, MIDDLE)
        d('wait 1000')
        d('decisions advice d1|Which database|backend|codex|Postgres|0;d2|The price|website|muse||1')
        d('wait 1000')
        self.assertEqual((d.now['decisions'], d.now['decision']), (2, 0))
        d.stroke(MIDDLE, 330, MIDDLE, 180)
        d('wait 1000')
        self.assertEqual(d.now['decision'], 1)


if __name__ == '__main__':
    unittest.main()

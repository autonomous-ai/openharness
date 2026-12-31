#!/usr/bin/env python3
"""Logo table (main/pod/engine_logos.c): sizes 34/44/72, every engine, the two small ones within budget. And the icons of DECISIONS."""
import importlib.util
import re
import unittest
from pathlib import Path

PRO = Path(__file__).resolve().parents[1]
C = (PRO / 'main/pod/engine_logos.c').read_text()
H = (PRO / 'main/pod/engine_logos.h').read_text()
ENGINES = "agy amp claude codex commandcode copilot cursor devin grok hermes kilo muse opencode pi".split()


class LogoTests(unittest.TestCase):
    def test_sizes(self):
        self.assertIn('POD_LOGO_NSIZES = 3', H)
        self.assertIn('pod_logo_sizes[POD_LOGO_NSIZES] = {34, 44, 72}', C)

    def test_sizes_every_engine_and_budget(self):
        total = 0
        for e in ENGINES:
            for s in (34, 44):
                self.assertTrue(re.search(r'l_%s_%d_px\[%d\]' % (e, s, s * s), C), (e, s))
                total += s * s * 3
        print('34 and 44 px logo bytes (px + alpha):', total)
        self.assertLessEqual(total, 135 * 1000)

    def test_only_the_round_dial_carries_a_card_logo(self):
        self.assertNotIn('POD_LOGO_MAX >= 34', C)
        self.assertEqual(C.count('#if POD_LOGO_MAX == 34'), 2 * len(ENGINES))

    def test_the_icons_are_as_their_paths(self):   # to 1 of 255: two hosts need not round alike
        spec = importlib.util.spec_from_file_location('icons', PRO / 'scripts/gen_decision_icons.py')
        icons = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(icons)
        want, have = ([[int(n) for n in re.findall(r'\d+', line)] for line in text.splitlines()] for text in (icons.header(), icons.OUT.read_text()))
        self.assertEqual([len(line) for line in want], [len(line) for line in have])
        self.assertLessEqual(max(abs(a - b) for w, h in zip(want, have) for a, b in zip(w, h)), 1)

    def test_a_card_logo_has_round_corners(self):
        for e in ENGINES:
            a = [int(v) for v in re.search(r'l_%s_34_a\[1156\] = \{([\d,]+)\}' % e, C).group(1).split(',')]
            self.assertEqual([a[0], a[33], a[1122], a[1155]], [0] * 4, e)


if __name__ == '__main__':
    unittest.main()

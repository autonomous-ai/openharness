#!/usr/bin/env python3
"""The Eye's faces, baked by the Pro's scripts/gen_fonts.py --eye (run: python3 test/test_eye_fonts.py)."""
import math
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

EYE = Path(__file__).resolve().parents[1]
PRO = EYE.parents[1] / 'harness-pro' / 'firmware'
GEN = PRO / 'scripts' / 'gen_fonts.py'
HEADER = EYE / 'main' / 'screens' / 'eye_fonts.h'
CFLAGS = ['-std=c11', '-D_DEFAULT_SOURCE', '-Wall', '-Wextra', '-Werror', '-O1', '-g',
          '-fsanitize=undefined,bounds', '-fno-sanitize-recover=all']
FACES = {'ey_30': 30, 'ey_24': 24, 'ey_17': 17, 'ey_14': 14}
MARKS = [0x2026, 0x2713, 0x2717]   # … ✓ ✗
# Latin-1, then the Vietnamese precomposed letters and the 12 outside that block; a face's extras follow.
CODEPOINTS = list(range(32, 256)) + list(range(0x1ea0, 0x1efa)) + [0x102, 0x103, 0x110, 0x111, 0x128, 0x129,
                                                                   0x168, 0x169, 0x1a0, 0x1a1, 0x1af, 0x1b0]
GLYPH = re.compile(r'\{(\d+),(\d+),(\d+),(\d+),(\d+)\}')


def bake(font, out):
    r = subprocess.run([sys.executable, str(GEN), '--eye', '--font', str(font), '--out', str(out)],
                       capture_output=True, text=True, cwd=PRO)
    assert r.returncode == 0, r.stderr
    return out.read_text()


def parse(text, name):
    alpha = re.search(r'alpha_%s\[\]=\{(.*?)\};' % name, text, re.S).group(1)
    glyphs = re.search(r'glyphs_%s\[\]=\{(.*?)\};' % name, text, re.S).group(1)
    table = re.search(r'extras_%s\[\]=\{(.*?)\};' % name, text)
    return dict(extras=[int(v, 16) for v in table.group(1).split(',')] if table else [],
                height=int(re.search(r'const ht_pro_font_t %s=\{32,255,(\d+),' % name, text).group(1)),
                glyphs=[tuple(int(v) for v in g) for g in GLYPH.findall(glyphs)],
                alpha=bytes(int(v) for v in alpha.replace('\n', '').strip(',').split(',')))


def mask(font, cp):
    off, width, _, top, rows = font['glyphs'][(CODEPOINTS + font['extras']).index(cp)]
    return width, top, rows, font['alpha'][off:off + (width * rows + 1) // 2]


class EyeFontTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.out = Path(cls.tmp.name) / 'eye_fonts.c'
        cls.text = bake(PRO / 'fonts' / 'LiberationSans-Regular.ttf', cls.out)

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def test_only_the_eye_faces(self):
        names = re.findall(r'const ht_pro_font_t (\w+)=', self.text)
        self.assertEqual(names, list(FACES))
        declared = re.search(r'extern const ht_pro_font_t ([^;]*);', HEADER.read_text()).group(1)
        self.assertEqual([n.strip() for n in declared.split(',')], names)

    def test_marks(self):
        # Liberation Sans has no ✓ or ✗: they must still draw as the marks, never as the '?' stand-in.
        for name in FACES:
            font = parse(self.text, name)
            self.assertEqual(font['extras'], MARKS, name)
            for cp in MARKS:
                self.assertTrue(any(mask(font, cp)[3]), '%s U+%04X has no ink' % (name, cp))
                self.assertNotEqual(mask(font, cp), mask(font, ord('?')), '%s U+%04X is a ?' % (name, cp))

    def test_font_follows_font_flag(self):
        inter = bake(PRO / 'fonts' / 'Inter-Regular.ttf', Path(self.tmp.name) / 'inter.c')
        for name in FACES:
            self.assertNotEqual(parse(inter, name)['alpha'], parse(self.text, name)['alpha'], name)

    def test_heights(self):
        for name, size in FACES.items():
            self.assertEqual(parse(self.text, name)['height'], math.ceil(size * 1.375), name)

    def test_compiles_with_eye_fonts_h(self):
        use = Path(self.tmp.name) / 'use.c'
        use.write_text('#include "eye_fonts.h"\n'
                       'const void *const eye_faces[] = {%s};\n' % ', '.join('&' + f for f in FACES))
        r = subprocess.run(['cc', *CFLAGS, '-I', str(PRO / 'main' / 'display'), '-I', str(HEADER.parent),
                            '-c', str(self.out), str(use)], capture_output=True, text=True, cwd=self.tmp.name)
        self.assertEqual(r.returncode, 0, r.stderr)


if __name__ == '__main__':
    unittest.main(verbosity=2)

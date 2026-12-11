#!/usr/bin/env python3
"""The Eye's face and icons (scripts/gen_eye_art.py -> main/screens/eye_art.{c,h}).

The bitmaps are read back through a C probe compiled against the committed eye_art.c, so the test sees what the
screens will draw, not the script's own view of it."""
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

EYE = Path(__file__).resolve().parents[1]
PRO_DISPLAY = EYE.parents[1] / "harness-pro" / "firmware" / "main" / "display"
HEADER = EYE / "main" / "screens" / "eye_art.h"
SOURCE = EYE / "main" / "screens" / "eye_art.c"
SIZES = {   # the mockup's sizes: a face's viewBox is 160 x 140, Eye off's icon 56 x 56, Too dark's sun 32 x 32
    "eye_face": (160, 140), "eye_face_happy": (160, 140), "eye_face_sleep": (160, 140),
    "eye_icon_eyeoff": (56, 56), "eye_icon_sun": (32, 32),
}
BODY = {"eye_face": 0xE8E8ED, "eye_face_happy": 0xE8E8ED, "eye_face_sleep": 0xC7C7CC}
ICON_INK = {"eye_icon_eyeoff": 0x8E8E93, "eye_icon_sun": 0xFFB340}   # the mockup's muted grey; its warn amber


def rgb565(rgb: int) -> int:
    r, g, b = rgb >> 16, (rgb >> 8) & 0xFF, rgb & 0xFF
    return ((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3)


def probe() -> dict:
    """Per symbol: width, height, the centre's pixel and alpha, the four corners' alpha, the most opaque pixel."""
    lines = ['#include <stdio.h>', '#include "screens/eye_art.h"',
             'static void show(const char *n, const ht_pro_bitmap_t *b) {',
             '    int w = b->width, h = b->height, c = h / 2 * w + w / 2, best = 0;',
             '    for (int i = 1; i < w * h; i++) if (b->alpha[i] > b->alpha[best]) best = i;',
             '    printf("%s %d %d %u %u %u %u %u %u %u\\n", n, w, h, b->pixels[c], b->alpha[c], b->alpha[0],',
             '           b->alpha[w - 1], b->alpha[(h - 1) * w], b->alpha[h * w - 1], b->pixels[best]);',
             '}', 'int main(void) {']
    lines += [f'    show("{n}", &{n});' for n in SIZES] + ['    return 0;', '}']
    with tempfile.TemporaryDirectory() as tmp:
        main_c, exe = Path(tmp, "probe.c"), Path(tmp, "probe")
        main_c.write_text("\n".join(lines) + "\n")
        subprocess.run([os.environ.get("CC", "cc"), "-std=c11", "-Wall", "-Wextra", "-Werror",
                        "-I", str(EYE / "main"), "-I", str(PRO_DISPLAY), str(main_c), str(SOURCE), "-o", str(exe)],
                       check=True)
        out = subprocess.run([str(exe)], check=True, capture_output=True, text=True).stdout
    return {f[0]: [int(v) for v in f[1:]] for f in (l.split() for l in out.splitlines())}


class EyeArtTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.art = probe()

    def test_committed_art_is_fresh(self):
        r = subprocess.run([sys.executable, str(EYE / "scripts" / "gen_eye_art.py"), "--check"],
                           capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)

    def test_header_declares_the_five(self):
        text = HEADER.read_text()
        for n in SIZES:
            self.assertRegex(text, rf"extern const ht_pro_bitmap_t {n};")

    def test_sizes(self):
        for n, wh in SIZES.items():
            self.assertEqual(tuple(self.art[n][:2]), wh, n)

    def test_face_body_at_centre(self):
        for n, body in BODY.items():
            self.assertEqual(self.art[n][2], rgb565(body), n)
            self.assertEqual(self.art[n][3], 255, n)

    def test_corners_clear(self):
        for n in SIZES:
            self.assertEqual(self.art[n][4:8], [0, 0, 0, 0], n)

    def test_icons_in_their_ink(self):
        for n, ink in ICON_INK.items():
            self.assertEqual(self.art[n][8], rgb565(ink), n)


if __name__ == "__main__":
    unittest.main()

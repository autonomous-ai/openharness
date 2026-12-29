#!/usr/bin/env python3
"""Harness Max's app icons (scripts/gen_app_icons.py -> its main/app/max_app_icons.{c,h}).

GeneratorTests prove the generator's rules on synthetic art built here, so they run with no source art present.
CommittedTests check the baked output against the real art and its README. What the Max draws: its test_max_icons.py."""
import contextlib
import importlib.util
import io
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from PIL import Image, ImageDraw

PRO = Path(__file__).resolve().parents[1]
_spec = importlib.util.spec_from_file_location("gen_app_icons", PRO / "scripts" / "gen_app_icons.py")
gen = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(gen)


def art(rgb, size=512) -> Image.Image:
    return Image.new("RGBA", (size, size), (*rgb, 255))


class GeneratorTests(unittest.TestCase):
    def test_shadow_is_cleared_and_cropped(self):
        # A rounded tile over its drop shadow, as macOS draws an app icon: the crop drops the shadow around the tile's
        # box, and only the clearing of alpha < 64 drops the shadow left in the box's corners, beside the rounding.
        im = Image.new("RGBA", (512, 512), (0, 0, 0, 0))
        im.paste(Image.new("RGBA", (480, 480), (0, 0, 0, 40)), (16, 16))   # the drop shadow, 40 px wider each side
        ImageDraw.Draw(im).rounded_rectangle((56, 56, 455, 455), radius=90, fill=(0x1F, 0x9C, 0xF0, 255))
        for s in gen.SIZES:
            px, alpha = gen.icon(im, s)
            self.assertEqual((len(px), len(alpha)), (s * s, s * s))
            self.assertFalse([a for a in alpha if 0 < a < 64], s)
            mid = s // 2
            for x, y in ((mid, 0), (mid, s - 1), (0, mid), (s - 1, mid)):
                self.assertGreaterEqual(alpha[y * s + x], 128, (s, x, y))

    def test_unknown_art_is_refused(self):
        with tempfile.TemporaryDirectory() as d:
            art((0x2C, 0x2E, 0x3A)).save(Path(d) / "chatgpt.png")
            with self.assertRaisesRegex(ValueError, r"chatgpt\.png"):
                gen.render(Path(d))

    def test_a_small_source_is_baked_as_given(self):   # the vendor's largest, never upscaled first
        with tempfile.TemporaryDirectory() as d:
            art((0x14, 0x14, 0x14), size=128).save(Path(d) / "terminal-app.png")
            c, _ = gen.render(Path(d))
            for n in gen.SIZES:
                self.assertIn(f"m_terminal_app_{n}_px[{n * n}]", c)

    def test_check_mode(self):
        with tempfile.TemporaryDirectory() as d:
            src, out, empty = Path(d) / "src", Path(d) / "out", Path(d) / "empty"
            for p in (src, out, empty):
                p.mkdir()
            art((0xD9, 0x76, 0x56)).save(src / "claude.png")
            with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                self.assertEqual(gen.main([], src, out), 0)
                self.assertEqual(gen.main(["--check"], src, out), 0)
                with open(out / "max_app_icons.c", "a") as f:
                    f.write(" ")
                self.assertEqual(gen.main(["--check"], src, out), 1)
                self.assertEqual(gen.main(["--check"], src, empty), 1)


class CommittedTests(unittest.TestCase):
    """The Max's committed max_app_icons.{c,h} against the art in .github/assets/apps and its README."""

    @classmethod
    def setUpClass(cls):
        cls.c = (gen.DEST / "max_app_icons.c").read_text()
        readme = (gen.SRC / "README.md").read_text()
        cls.art = sorted(p.stem for p in gen.SRC.glob("*.png"))
        cls.readme_rows = re.findall(r"^\| `([^`]+)\.png` \|", readme, re.M)
        cls.left_out = re.findall(r"^- `([^`]+)`:", readme.split("\n## Left out\n", 1)[1], re.M)

    def test_rows_match_art_and_readme(self):
        rows = re.findall(r'^    \{"([^"]+)", \{m_', self.c, re.M)
        self.assertEqual(sorted(rows), sorted(self.art + ["terminal"]))
        # Each PNG has one source row and every other app is left out: no row outlives its art, no app is in both.
        self.assertEqual(sorted(self.readme_rows), self.art)
        self.assertEqual(sorted(self.left_out), sorted(set(gen.APPS) - set(self.art)))

    def test_art_is_clean(self):
        # Square RGBA, 512 px or the vendor's largest down to 128, and no ancillary PNG chunk (ICC profile, text, EXIF,
        # time): nothing sips or a vendor wrote besides the pixels reaches the repo.
        for path in sorted(gen.SRC.glob("*.png")):
            with Image.open(path) as im:
                self.assertEqual((im.mode, im.width), ("RGBA", im.height), path.name)
                self.assertTrue(128 <= im.width <= 512, path.name)
            data, i, ancillary = path.read_bytes(), 8, []
            while i < len(data):
                kind = data[i + 4:i + 8].decode("latin-1")
                if kind[0].islower():
                    ancillary.append(kind)
                i += 12 + int.from_bytes(data[i:i + 4], "big")
            self.assertEqual(ancillary, [], path.name)

    def test_tim_is_drawn_from_its_master(self):
        # harness.png is one of Tim's icons, which docs/branding/tim/build_icons.py draws for every platform from the one
        # master, tim-framed.svg (#5611): its --check fails when any of them, here or in the apps, differs.
        tim = gen.SRC.parents[2] / "docs" / "branding" / "tim" / "build_icons.py"
        run = subprocess.run([sys.executable, str(tim), "--check"], capture_output=True, text=True, timeout=120)
        self.assertEqual(run.returncode, 0, run.stderr)


if __name__ == "__main__":
    unittest.main()

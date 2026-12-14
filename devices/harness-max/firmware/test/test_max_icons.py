#!/usr/bin/env python3
"""The Max's 104, 44, 72, 28 and 56 px app icons, baked by the Pro's scripts/gen_app_icons.py --max into
main/app/max_app_icons.{c,h}, Harness's own at every size, with the `>_` tile it draws for the daemon's `terminal`.

The Pro's own icons and their --check stay in the Pro's test/test_app_icons.py."""
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

MAX = Path(__file__).resolve().parents[1]
PRO = MAX.parents[1] / "harness-pro" / "firmware"
GEN = PRO / "scripts" / "gen_app_icons.py"
APP = MAX / "main" / "app"
CFLAGS = ["-std=c11", "-D_DEFAULT_SOURCE", "-Wall", "-Wextra", "-Werror", "-O1", "-g", "-fsanitize=undefined,bounds",
          "-fno-sanitize-recover=all"]


def gen(*args) -> subprocess.CompletedProcess:
    return subprocess.run([sys.executable, str(GEN), *args], capture_output=True, text=True)


class MaxIconTests(unittest.TestCase):
    def test_committed_files_are_fresh(self):
        run = gen("--max", "--check")
        self.assertEqual(run.returncode, 0, run.stderr)

    def test_committed_files_hold_the_104_px_set(self):
        self.assertIn("max_app_icon(", (APP / "max_app_icons.h").read_text())
        self.assertIn("m_orca_104_px[10816]", (APP / "max_app_icons.c").read_text())

    def test_committed_files_hold_the_44_px_set(self):
        self.assertIn("max_app_icon_44(", (APP / "max_app_icons.h").read_text())
        self.assertIn("m_orca_44_px[1936]", (APP / "max_app_icons.c").read_text())

    def test_committed_files_hold_the_28_px_set(self):
        self.assertIn("max_app_icon_28(", (APP / "max_app_icons.h").read_text())
        self.assertIn("m_orca_28_px[784]", (APP / "max_app_icons.c").read_text())

    def test_committed_files_hold_the_56_px_set(self):
        c = (APP / "max_app_icons.c").read_text()
        self.assertIn("max_app_icon_56(", (APP / "max_app_icons.h").read_text())
        self.assertIn("m_orca_56_px[3136]", c)

    def test_committed_files_hold_harness_at_every_size(self):
        # Pets draws Harness's real icon wherever it draws the app (#5353): the app column and Apps card (104), Back
        # (72), the card (44); the Inbox mode its page header (28) and Apps rows (56).
        c = (APP / "max_app_icons.c").read_text()
        for n in (104, 44, 72, 28, 56):
            self.assertIn(f"m_harness_{n}_px[{n * n}]", c)

    def test_committed_files_hold_the_72_px_set(self):
        self.assertIn("max_app_icon_72(", (APP / "max_app_icons.h").read_text())
        self.assertIn("m_orca_72_px[5184]", (APP / "max_app_icons.c").read_text())

    def run_c(self, main: str) -> subprocess.CompletedProcess:
        """Compiles main with the committed max_app_icons.c and runs it."""
        with tempfile.TemporaryDirectory() as d:
            (Path(d) / "main.c").write_text(main)
            exe = Path(d) / "lookup"
            cc = subprocess.run(["cc", *CFLAGS, f"-I{APP}", "-o", str(exe), str(Path(d) / "main.c"),
                                 str(APP / "max_app_icons.c")], capture_output=True, text=True)
            self.assertEqual(cc.returncode, 0, cc.stderr)
            return subprocess.run([str(exe)], capture_output=True, text=True)

    def test_lookup(self):
        main = ('#include <stdio.h>\n#include "max_app_icons.h"\n'
                "int main(void) {\n"
                '    const max_app_icon_t *i = max_app_icon("orca");\n'
                '    if (!i || i->size != 104 || !i->rgb565 || !i->alpha) { puts("orca"); return 1; }\n'
                '    const max_app_icon_t *s = max_app_icon_44("orca");\n'
                '    if (!s || s->size != 44 || !s->rgb565 || !s->alpha) { puts("orca 44"); return 1; }\n'
                '    const max_app_icon_t *b = max_app_icon_72("orca");\n'
                '    if (!b || b->size != 72 || !b->rgb565 || !b->alpha) { puts("orca 72"); return 1; }\n'
                # The daemon's `terminal` (an app it cannot name) has the drawn tile at every size.
                '    const max_app_icon_t *t = max_app_icon("terminal");\n'
                '    if (!t || t->size != 104 || !t->rgb565 || !t->alpha) { puts("terminal"); return 1; }\n'
                '    const max_app_icon_t *t44 = max_app_icon_44("terminal");\n'
                '    if (!t44 || t44->size != 44 || !t44->rgb565 || !t44->alpha) { puts("terminal 44"); return 1; }\n'
                '    const max_app_icon_t *t72 = max_app_icon_72("terminal");\n'
                '    if (!t72 || t72->size != 72 || !t72->rgb565 || !t72->alpha) { puts("terminal 72"); return 1; }\n'
                # Harness: its real icon at every size.
                '    const max_app_icon_t *hs[] = {max_app_icon("harness"), max_app_icon_44("harness"),\n'
                '        max_app_icon_72("harness"), max_app_icon_28("harness"), max_app_icon_56("harness")};\n'
                '    const int sizes[] = {104, 44, 72, 28, 56};\n'
                '    for (int k = 0; k < 5; k++)\n'
                '        if (!hs[k] || hs[k]->size != sizes[k] || !hs[k]->rgb565 || !hs[k]->alpha) {\n'
                '            printf("harness %d\\n", sizes[k]); return 1; }\n'
                '    const max_app_icon_t *h = max_app_icon_56("orca");\n'
                '    if (!h || h->size != 56 || !h->rgb565 || !h->alpha) { puts("orca 56"); return 1; }\n'
                # Rex's own app icon (#5345) at the Max's sizes.
                '    const max_app_icon_t *r = max_app_icon("rex");\n'
                '    if (!r || r->size != 104 || !max_app_icon_44("rex") || !max_app_icon_72("rex")) { puts("rex"); return 1; }\n'
                '    const char *absent[] = {NULL, "", "nope"};\n'
                "    for (size_t k = 0; k < sizeof absent / sizeof absent[0]; k++)\n"
                '        if (max_app_icon(absent[k]) || max_app_icon_44(absent[k])\n'
                '            || max_app_icon_72(absent[k])) {\n'
                '            printf("%s\\n", absent[k]); return 1; }\n'
                "    return 0;\n}\n")
        run = self.run_c(main)
        self.assertEqual(run.returncode, 0, "max_app_icon is wrong for " + run.stdout + run.stderr)

    def test_terminal_tile_is_v5s(self):
        # v5's tile at each size: a rounded square (24 %) of #222 inside a 2 px #2A2A32 border, ">_" in #EAEAF0.
        for lookup in ("max_app_icon", "max_app_icon_44", "max_app_icon_72"):
            with self.subTest(lookup=lookup):
                self.check_terminal_tile(lookup)

    def check_terminal_tile(self, lookup: str):
        main = ('#include <stdio.h>\n#include "max_app_icons.h"\n'
                "static unsigned c565(unsigned rgb) {\n"
                "    return ((rgb >> 19 & 0x1F) << 11) | ((rgb >> 10 & 0x3F) << 5) | (rgb >> 3 & 0x1F); }\n"
                "int main(void) {\n"
                f'    const max_app_icon_t *t = {lookup}("terminal");\n'
                '    if (!t) { puts("no tile"); return 1; }\n'
                "    const int n = t->size;\n"
                # The rounded corners are clear; the middle and the middle of each edge are opaque.
                "    const int corner[] = {0, n - 1, (n - 1) * n, n * n - 1};\n"
                "    for (int k = 0; k < 4; k++)\n"
                '        if (t->alpha[corner[k]]) { printf("corner %d\\n", k); return 1; }\n'
                "    const int solid[] = {n / 2 * n + n / 2, n / 2, n / 2 * n, n / 2 * n + n - 1, (n - 1) * n + n / 2};\n"
                "    for (int k = 0; k < 5; k++)\n"
                '        if (t->alpha[solid[k]] != 255) { printf("solid %d\\n", k); return 1; }\n'
                # The fill, left of the glyph and clear of the border.
                '    if (t->rgb565[n / 2 * n + 8] != c565(0x222222)) { puts("fill"); return 1; }\n'
                # The glyph's ink: pixels about as light as #EAEAF0, at least 40 at 104 px and as many for the area below.
                "    int ink = 0;\n"
                "    for (int k = 0; k < n * n; k++)\n"
                "        if ((t->rgb565[k] >> 11) >= 27 && (t->rgb565[k] >> 5 & 0x3F) >= 55) ink++;\n"
                '    if (ink < 40 * n * n / (104 * 104)) { printf("ink %d\\n", ink); return 1; }\n'
                "    return 0;\n}\n")
        run = self.run_c(main)
        self.assertEqual(run.returncode, 0, f"the terminal tile is wrong at {lookup}: " + run.stdout + run.stderr)

    def test_unknown_argument_is_refused(self):
        # Before --max, any argument but --check was ignored, so `--max --check` would quietly check the Pro's files.
        # No --check here: a writing run is the one that could touch the Max's files.
        max_c = APP / "max_app_icons.c"
        before = max_c.stat().st_mtime_ns
        run = gen("--max", "--bogus")
        self.assertEqual(run.returncode, 2, run.stderr)
        self.assertEqual(max_c.stat().st_mtime_ns, before)


if __name__ == "__main__":
    unittest.main()

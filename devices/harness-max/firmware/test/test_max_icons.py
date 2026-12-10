#!/usr/bin/env python3
"""The Max's 104 px, 44 px and 72 px app icons, baked by the Pro's scripts/gen_app_icons.py --max into
main/app/max_app_icons.{c,h}.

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

    def test_committed_files_hold_the_72_px_set(self):
        self.assertIn("max_app_icon_72(", (APP / "max_app_icons.h").read_text())
        self.assertIn("m_orca_72_px[5184]", (APP / "max_app_icons.c").read_text())

    def test_lookup(self):
        main = ('#include <stdio.h>\n#include "max_app_icons.h"\n'
                "int main(void) {\n"
                '    const max_app_icon_t *i = max_app_icon("orca");\n'
                '    if (!i || i->size != 104 || !i->rgb565 || !i->alpha) { puts("orca"); return 1; }\n'
                '    const max_app_icon_t *s = max_app_icon_44("orca");\n'
                '    if (!s || s->size != 44 || !s->rgb565 || !s->alpha) { puts("orca 44"); return 1; }\n'
                '    const max_app_icon_t *b = max_app_icon_72("orca");\n'
                '    if (!b || b->size != 72 || !b->rgb565 || !b->alpha) { puts("orca 72"); return 1; }\n'
                '    const char *absent[] = {NULL, "", "nope", "harness", "terminal", "rex"};\n'
                "    for (size_t k = 0; k < sizeof absent / sizeof absent[0]; k++)\n"
                '        if (max_app_icon(absent[k]) || max_app_icon_44(absent[k])\n'
                '            || max_app_icon_72(absent[k])) {\n'
                '            printf("%s\\n", absent[k]); return 1; }\n'
                "    return 0;\n}\n")
        with tempfile.TemporaryDirectory() as d:
            (Path(d) / "main.c").write_text(main)
            exe = Path(d) / "lookup"
            cc = subprocess.run(["cc", *CFLAGS, f"-I{APP}", "-o", str(exe), str(Path(d) / "main.c"),
                                 str(APP / "max_app_icons.c")], capture_output=True, text=True)
            self.assertEqual(cc.returncode, 0, cc.stderr)
            run = subprocess.run([str(exe)], capture_output=True, text=True)
            self.assertEqual(run.returncode, 0, "max_app_icon is wrong for " + run.stdout + run.stderr)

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

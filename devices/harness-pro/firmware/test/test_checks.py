#!/usr/bin/env python3
"""The checks check: run.sh runs every part whatever went before it and names each red at the end, and golden.sh refuses
a Pillow that is not CI's. With stand-ins for the compiler, python3 and bash: nothing is built here."""
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent

# Stands for cc, python3 and bash, and for mktemp where $RED names it. What it is asked for goes to $PARTS, and what
# $RED names fails. A program that "cc" makes does the same when it is run; the light's picture is all black but for the
# pixel run.sh reads.
STAND_IN = f"""#!{sys.executable}
import os, sys
me, args = os.path.basename(sys.argv[0]), sys.argv[1:]
def part(name):
    with open(os.environ["PARTS"], "a") as f: f.write(name + "\\n")
    if name in os.environ["RED"].split(","): sys.exit(1)
if me == "cc":
    out = args[args.index("-o") + 1]
    part("cc " + os.path.basename(out))
    if "-c" not in args:
        os.symlink(__file__, out)
elif me in ("python3", "bash"):
    part(os.path.basename(next(a for a in args if not a.startswith("-"))))
else:
    if me == "pod_render" and "dark" not in os.environ["RED"]:
        with open(args[1], "wb") as f:
            f.seek(15 + (690 * 720 + 10) * 3)
            f.write(bytes((0, 4, 8)))
    part(me)
"""


class RunSh(unittest.TestCase):
    def run_sh(self, *red, stands_for=("cc", "python3", "bash")):
        with tempfile.TemporaryDirectory() as d:
            d = Path(d)
            (d / "bin").mkdir()
            (d / "bin" / "stand-in").write_text(STAND_IN)
            (d / "bin" / "stand-in").chmod(0o755)
            for name in stands_for:
                (d / "bin" / name).symlink_to("stand-in")
            cjson = d / "idf" / "components" / "json" / "cJSON"
            cjson.mkdir(parents=True)
            (cjson / "cJSON.c").touch()
            (d / "parts").touch()
            env = {**os.environ, "PATH": f"{d / 'bin'}:/usr/bin:/bin", "IDF_PATH": str(d / "idf"), "PARTS": str(d / "parts"),
                   "RED": ",".join(red)}
            run = subprocess.run(["/bin/bash", str(HERE / "run.sh")], env=env, capture_output=True, text=True, timeout=60)
            return run, (d / "parts").read_text().split("\n")

    def test_all_green(self):
        run, parts = self.run_sh()
        self.assertEqual((run.returncode, run.stderr), (0, ""))
        self.assertIn("soak_pro_sim.py", parts)

    def test_every_part_runs_and_each_red_is_named(self):
        _, all_parts = self.run_sh()
        # A script, a program, one that does not build, one of a loop, the light's pixel, and the very last part.
        red = ["test_pro_ask.py", "test_ph_views", "cc test_needs", "test_pro_cable_max", "dark", "soak_pro_sim.py"]
        run, parts = self.run_sh(*red)
        self.assertEqual(run.returncode, 1)
        self.assertEqual([p for p in parts if p != "test_needs"], [p for p in all_parts if p != "test_needs"])
        said = run.stderr[run.stderr.index("run.sh: red:"):]
        for name in ("test_pro_ask.py", "test_ph_views", "test_needs", "test_pro_cable_max", "the light's pixel", "soak_pro_sim.py"):
            self.assertIn(name, said)
        self.assertNotIn("test_pro_app.py", said)

    def test_one_red_long_before_the_end(self):
        run, parts = self.run_sh("test_pro_ask.py")
        self.assertIn("soak_pro_sim.py", parts)
        self.assertEqual(run.returncode, 1)

    def test_what_every_part_needs_stops_it(self):
        # With no folder of its own it would write into /, and with no letters nothing draws.
        run, parts = self.run_sh("mktemp", stands_for=("cc", "python3", "bash", "mktemp"))
        self.assertEqual((run.returncode, parts), (1, ["mktemp", ""]))
        run, parts = self.run_sh("gen_fonts.py")
        self.assertEqual((run.returncode, parts), (1, ["gen_fonts.py", ""]))
        self.assertIn("gen_fonts.py", run.stderr)


class GoldenSh(unittest.TestCase):
    def test_another_pillow_is_refused(self):
        # Pillow 13 bakes the letters into other bytes: its pictures match on no machine that has CI's.
        with tempfile.TemporaryDirectory() as d:
            (Path(d) / "PIL").mkdir()
            (Path(d) / "PIL" / "__init__.py").write_text('__version__ = "13.0.0"\n')
            for args in ([], ["--check"]):
                run = subprocess.run(["bash", str(HERE / "golden.sh"), *args], env={**os.environ, "PYTHONPATH": d},
                                     capture_output=True, text=True, timeout=60)
                self.assertEqual((run.returncode, run.stdout), (2, ""))
                self.assertRegex(run.stderr, r"^golden: needs Pillow [0-9.]+ \(CI's pin\), and python3 has 13\.0\.0\n$")


if __name__ == "__main__":
    unittest.main()

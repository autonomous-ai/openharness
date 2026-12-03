"""An `npm ci` on a runner that hangs or fails is cut off and tried again, at most three times, each retry named: one
shard's backend install hung 29 minutes (run 47017827062) where it takes about 15 seconds."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts/npm-ci.sh"

# npm as a runner's registry answers it: each call takes the next of $OUTCOMES (ok, fail or hang; the last one repeats)
# and records its folder and arguments. A hang is one that never ends: only the script's timeout stops it.
FAKE_NPM = """#!/bin/sh
echo "$PWD npm $*" >> "$STATE/calls"
n=$(wc -l < "$STATE/calls")
outcome=$(echo "$OUTCOMES" | tr ' ' '\\n' | sed -n "${n}p")
[ -n "$outcome" ] || outcome=${OUTCOMES##* }
case "$outcome" in
  ok) exit 0 ;;
  fail) exit 1 ;;
  hang) exec sleep 60 ;;
esac
"""


class NpmCiTests(unittest.TestCase):
    def install(self, *outcomes, args=None):
        with tempfile.TemporaryDirectory() as state:
            state = Path(state).resolve()
            bin_dir, folder = state / "bin", state / "backend"
            bin_dir.mkdir()
            folder.mkdir()
            (bin_dir / "npm").write_text(FAKE_NPM)
            (bin_dir / "npm").chmod(0o755)
            env = {**os.environ, "PATH": f"{bin_dir}:{os.environ['PATH']}", "STATE": str(state),
                   "OUTCOMES": " ".join(outcomes)}
            done = subprocess.run(["bash", str(SCRIPT), *([str(folder), "1"] if args is None else args)], env=env,
                                  stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=30)
            calls = state / "calls"
            self.folder = folder
            return done, calls.read_text().splitlines() if calls.exists() else []

    def test_an_install_that_works_runs_once_without_a_warning(self):
        done, calls = self.install("ok")
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.assertEqual(calls, [f"{self.folder} npm ci --no-audit --no-fund"])
        self.assertNotIn("::", done.stdout)

    def test_a_hung_install_is_cut_off_and_tried_again_naming_the_folder_and_why(self):
        done, calls = self.install("hang", "ok")
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.assertEqual(len(calls), 2)
        self.assertIn("::warning title=npm ci::npm ci in backend: attempt 1 of 3 timed out after 1s; trying again",
                      done.stdout)

    def test_a_failed_install_is_tried_again_with_its_exit_code(self):
        done, calls = self.install("fail", "hang", "ok")
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.assertEqual(len(calls), 3)
        self.assertIn("::warning title=npm ci::npm ci in backend: attempt 1 of 3 failed (exit 1); trying again",
                      done.stdout)
        self.assertIn("::warning title=npm ci::npm ci in backend: attempt 2 of 3 timed out after 1s; trying again",
                      done.stdout)

    def test_an_install_that_keeps_failing_stops_after_three_attempts_naming_npm(self):
        done, calls = self.install("fail")
        self.assertEqual(done.returncode, 1)
        self.assertEqual(len(calls), 3)
        self.assertIn("::error title=npm ci::npm ci in backend failed after 3 attempts, the last failed (exit 1)",
                      done.stdout)

    def test_a_missing_argument_is_a_usage_error(self):
        done, calls = self.install("ok", args=["backend"])
        self.assertEqual(done.returncode, 2)
        self.assertIn("usage: npm-ci.sh FOLDER SECONDS", done.stderr)
        self.assertEqual(calls, [])


if __name__ == "__main__":
    unittest.main()

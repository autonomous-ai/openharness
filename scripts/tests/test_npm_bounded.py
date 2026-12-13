"""An npm install on a runner that hangs or fails is cut off and tried again, at most three times, each retry named: one
shard's backend install hung 29 minutes (run 47017827062) where it takes about 15 seconds."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts/npm-bounded.sh"

# npm as a runner's registry answers it: each call takes the next of $OUTCOMES (ok, fail, slow-fail, hang or stuck; the
# last one repeats) and records its folder, arguments, $SEEN and whether a node_modules was there. A hang is one the
# TERM of the script's timeout ends; a stuck one ignores the TERM too, and only the KILL after it ends it: each exits at
# once with a code FAKE_TIMEOUT turns into what timeout reports for it. Each call leaves a node_modules behind, as a
# cut-off install does.
FAKE_NPM = """#!/bin/sh
modules=none; [ -e node_modules ] && modules=left
echo "$PWD npm $* seen=$SEEN modules=$modules" >> "$STATE/calls"
mkdir -p node_modules/partial
n=$(wc -l < "$STATE/calls")
outcome=$(echo "$OUTCOMES" | tr ' ' '\\n' | sed -n "${n}p")
[ -n "$outcome" ] || outcome=${OUTCOMES##* }
case "$outcome" in
  ok) exit 0 ;;
  fail) exit 1 ;;
  slow-fail) sleep 2; exit 1 ;;
  hang) exit 201 ;;
  stuck) exit 202 ;;
esac
"""
# timeout without a clock: a real one cut a quick failure off on a loaded runner (load 49) and named it a timeout, and
# each stuck case waited 11 seconds. In POSIX sh for macOS and Linux, it records its arguments (`-k KILL SECONDS
# COMMAND...`), runs the command and reports a hang as GNU timeout does after the TERM (124), a stuck one after the
# KILL (137).
FAKE_TIMEOUT = """#!/bin/sh
echo "$*" >> "$STATE/timeouts"
shift 3
"$@"; code=$?
case $code in
  201) code=124 ;;
  202) code=137 ;;
esac
exit $code
"""
CI = ["ci", "--no-audit", "--no-fund"]


class NpmBoundedTests(unittest.TestCase):
    def install(self, *outcomes, npm_args=CI, where=None, seconds="1"):
        with tempfile.TemporaryDirectory() as state:
            state = Path(state).resolve()
            bin_dir, folder = state / "bin", state / "backend"
            bin_dir.mkdir()
            (folder / "node_modules").mkdir(parents=True)
            # The caller's own node_modules, which no argument may lead the script to remove.
            (state / "node_modules" / "kept").mkdir(parents=True)
            for name, text in (("npm", FAKE_NPM), ("timeout", FAKE_TIMEOUT)):
                (bin_dir / name).write_text(text)
                (bin_dir / name).chmod(0o755)
            env = {**os.environ, "PATH": f"{bin_dir}:{os.environ['PATH']}", "STATE": str(state),
                   "OUTCOMES": " ".join(outcomes), "SEEN": "1"}
            done = subprocess.run(["bash", str(SCRIPT), str(folder) if where is None else where, seconds, *npm_args],
                                  cwd=state, env=env, stdin=subprocess.DEVNULL, capture_output=True, text=True,
                                  timeout=60)
            calls, timeouts = state / "calls", state / "timeouts"
            self.timeouts = timeouts.read_text().splitlines() if timeouts.exists() else []
            self.folder = folder
            self.caller_modules_kept = (state / "node_modules" / "kept").is_dir()
            return done, calls.read_text().splitlines() if calls.exists() else []

    def test_an_install_that_works_runs_once_without_a_warning(self):
        done, calls = self.install("ok")
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.assertEqual(calls, [f"{self.folder} npm ci --no-audit --no-fund seen=1 modules=none"])
        self.assertEqual(self.timeouts, ["-k 10 1 npm ci --no-audit --no-fund"])
        self.assertNotIn("::", done.stdout)

    def test_npm_gets_the_arguments_given_and_the_environment(self):
        # The test services' install turns the packages' postinstall downloads off through the environment.
        done, calls = self.install("ok", npm_args=["install", "a@1", "b@2"])
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.assertEqual(calls, [f"{self.folder} npm install a@1 b@2 seen=1 modules=none"])

    def test_every_attempt_starts_without_the_last_ones_node_modules(self):
        # A cut-off `npm install` leaves a half-written node_modules that the next attempt would build on.
        done, calls = self.install("hang", "fail", "ok")
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.assertEqual([call.rsplit(" ", 1)[1] for call in calls], ["modules=none"] * 3)

    def test_a_hung_install_is_cut_off_and_tried_again_naming_the_folder_and_why(self):
        done, calls = self.install("hang", "ok")
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.assertEqual(len(calls), 2)
        self.assertIn("::warning title=npm ci::npm ci in backend: attempt 1 of 3 timed out after 1s; trying again",
                      done.stdout)

    def test_a_hung_install_that_needs_the_kill_is_named_as_timed_out(self):
        done, calls = self.install("stuck", "ok")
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

    def test_a_failure_is_named_by_its_exit_code_however_long_npm_took(self):
        # On a loaded runner (load 49) a quick failure took over the second and was named a timeout.
        done, calls = self.install("slow-fail", "ok")
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.assertEqual(len(calls), 2)
        self.assertIn("::warning title=npm ci::npm ci in backend: attempt 1 of 3 failed (exit 1); trying again",
                      done.stdout)

    def test_an_install_that_keeps_failing_stops_after_three_attempts_naming_npm(self):
        done, calls = self.install("fail")
        self.assertEqual(done.returncode, 1)
        self.assertEqual(len(calls), 3)
        self.assertIn("::error title=npm ci::npm ci in backend failed after 3 attempts, the last failed (exit 1)",
                      done.stdout)

    def test_a_missing_argument_is_a_usage_error(self):
        done, calls = self.install("ok", npm_args=[])
        self.assertEqual(done.returncode, 2)
        self.assertIn("usage: npm-bounded.sh FOLDER SECONDS NPM-ARGUMENTS...", done.stderr)
        self.assertEqual(calls, [])

    def test_an_empty_folder_or_a_bad_time_is_a_usage_error_that_removes_nothing(self):
        # `cd ""` succeeds and stays put: an empty FOLDER would remove the caller's node_modules and run npm there.
        for where, seconds in (("", "1"), (None, ""), (None, "3m"), (None, "0")):
            with self.subTest(where=where, seconds=seconds):
                done, calls = self.install("ok", where=where, seconds=seconds)
                self.assertEqual(done.returncode, 2, done.stdout + done.stderr)
                self.assertIn("usage: npm-bounded.sh FOLDER SECONDS NPM-ARGUMENTS...", done.stderr)
                self.assertEqual(calls, [])
                self.assertTrue(self.caller_modules_kept)


if __name__ == "__main__":
    unittest.main()

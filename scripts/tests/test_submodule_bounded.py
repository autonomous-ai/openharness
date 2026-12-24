"""A submodule GitHub refuses for a moment is cloned again after a growing wait, a few times at most, and is always the
commit its repository pins: one 403 failed a CLI shard before any test ran (run 51465118718, #6078)."""
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts/submodule-bounded.sh"
WORKFLOW = ROOT / ".github/workflows/ci.yml"
SUBMODULE = "components/json/cJSON"

# git, which each `submodule update` takes the next of $OUTCOMES for (the last one repeats) and the real git answers
# otherwise. `refused` is what GitHub's 403 printed; `half` is a clone cut off by the timeout with its commit checked out
# and a file not yet written, `stuck` one that needed the KILL; `other` leaves another commit than the pinned one, and
# `partial` says it is done with a file missing.
FAKE_GIT = """#!/bin/sh
case " $* " in *" submodule update "*) ;; *) exec "$REAL_GIT" "$@" ;; esac
echo "$*" >> "$STATE/updates"
n=$(wc -l < "$STATE/updates")
outcome=$(echo "$OUTCOMES" | tr ' ' '\\n' | sed -n "${n}p")
[ -n "$outcome" ] || outcome=${OUTCOMES##* }
case "$outcome" in
  ok) exec "$REAL_GIT" "$@" ;;
  refused) echo "fatal: unable to access 'https://github.com/x/y.git/': The requested URL returned error: 403" >&2
    exit 1 ;;
  half) "$REAL_GIT" "$@" && /bin/rm "$SDK/$SUBMODULE/cJSON.c"; exit 201 ;;
  stuck) exit 202 ;;
  partial) "$REAL_GIT" "$@" && /bin/rm "$SDK/$SUBMODULE/cJSON.c" ;;
  other) "$REAL_GIT" "$@" && "$REAL_GIT" -C "$SDK/$SUBMODULE" -c user.name=t -c user.email=t@t \\
    commit -q --allow-empty -m other ;;
esac
"""
# As in test_npm_bounded.py, without a clock: 201 stands for a command the TERM ended, 202 for one the KILL did.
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
FAKE_RM = """#!/bin/sh
[ -z "$RM_FAILS" ] || exit 1
exec /bin/rm "$@"
"""
FAKE_SLEEP = """#!/bin/sh
echo "$1" >> "$STATE/sleeps"
"""


class SubmoduleBoundedTests(unittest.TestCase):
    def setUp(self):
        self.state = Path(tempfile.mkdtemp()).resolve()
        self.addCleanup(shutil.rmtree, self.state)
        self.sdk = self.state / "sdk"
        bin_dir = self.state / "bin"
        bin_dir.mkdir()
        for name, text in (("git", FAKE_GIT), ("timeout", FAKE_TIMEOUT), ("sleep", FAKE_SLEEP),
                           ("rm", FAKE_RM)):
            (bin_dir / name).write_text(text)
            (bin_dir / name).chmod(0o755)
        # The person's own git settings stay out, and a clone from a folder is allowed.
        self.env = {**os.environ, "GIT_CONFIG_GLOBAL": "/dev/null", "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_COUNT": "2",
                    "GIT_CONFIG_KEY_0": "protocol.file.allow", "GIT_CONFIG_VALUE_0": "always",
                    "GIT_CONFIG_KEY_1": "maintenance.auto", "GIT_CONFIG_VALUE_1": "false",
                    "REAL_GIT": shutil.which("git"), "STATE": str(self.state), "SDK": str(self.sdk),
                    "SUBMODULE": SUBMODULE}
        source = self.state / "cjson"
        self.git(self.state, "init", "-q", str(source))
        (source / "cJSON.c").write_text("pinned\n")
        self.commit(source)
        self.pinned = self.git(source, "rev-parse", "HEAD")
        self.git(self.state, "init", "-q", str(self.sdk))
        self.git(self.sdk, "submodule", "--quiet", "add", f"file://{source}", SUBMODULE)
        self.commit(self.sdk)
        # A fresh checkout, as actions/checkout leaves it: the submodule is named and not cloned.
        self.git(self.sdk, "submodule", "--quiet", "deinit", "-f", "--all")
        shutil.rmtree(self.sdk / ".git/modules")
        # The source has moved on since: the pinned commit is not its newest.
        (source / "cJSON.c").write_text("newer\n")
        self.commit(source)
        self.git(source, "config", "uploadpack.allowReachableSHA1InWant", "true")
        self.env["PATH"] = f"{bin_dir}:{os.environ['PATH']}"

    def git(self, where, *args):
        return subprocess.run(["git", "-C", str(where), *args], env=self.env, check=True, capture_output=True,
                              text=True).stdout.strip()

    def commit(self, where):
        self.git(where, "add", "-A")
        self.git(where, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "x")

    def clone(self, *outcomes, args=None, rm_fails=""):
        done = subprocess.run(["bash", str(SCRIPT), *([str(self.sdk), SUBMODULE] if args is None else args)],
                              cwd=self.state, env={**self.env, "OUTCOMES": " ".join(outcomes), "RM_FAILS": rm_fails},
                              stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=60)

        def lines(name):
            return (self.state / name).read_text().splitlines() if (self.state / name).exists() else []
        self.updates, self.sleeps, self.timeouts = lines("updates"), lines("sleeps"), lines("timeouts")
        return done

    def assert_pinned(self):
        self.assertEqual(self.git(self.sdk / SUBMODULE, "rev-parse", "HEAD"), self.pinned)
        self.assertEqual((self.sdk / SUBMODULE / "cJSON.c").read_text(), "pinned\n")

    def test_a_clone_that_works_runs_once_without_a_wait_or_a_warning(self):
        done = self.clone("ok")
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.assert_pinned()
        self.assertEqual((len(self.updates), self.sleeps), (1, []))
        self.assertTrue(self.timeouts[0].startswith("-k 10 20 git "), self.timeouts)
        self.assertNotIn("::", done.stdout)

    def test_a_clone_refused_first_and_answered_later_is_the_pinned_commit(self):
        done = self.clone("refused", "refused", "refused", "ok")
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.assert_pinned()
        self.assertEqual(self.sleeps, ["5", "10", "20"])
        self.assertIn(f"::warning title=submodule::{SUBMODULE}: attempt 1 of 4 failed (exit 1); trying again in 5s",
                      done.stdout)

    def test_a_clone_always_refused_fails_after_four_attempts_with_a_clear_line(self):
        done = self.clone("refused")
        self.assertEqual(done.returncode, 1)
        self.assertEqual((len(self.updates), self.sleeps), (4, ["5", "10", "20"]))
        self.assertIn(f"::error title=submodule::{SUBMODULE} could not be cloned after 4 attempts, the last failed "
                      "(exit 1): no test ran", done.stdout)
        self.assertIn("error: 403", done.stderr)

    def test_a_clone_cut_off_half_written_is_made_again_from_nothing(self):
        # Its commit is checked out by then, so `submodule update` alone would take the half-written folder as done.
        done = self.clone("half", "ok")
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.assert_pinned()
        self.assertIn("attempt 1 of 4 timed out after 20s; trying again in 5s", done.stdout)

    def test_a_clone_that_needs_the_kill_is_named_as_timed_out(self):
        done = self.clone("stuck", "ok")
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.assert_pinned()
        self.assertIn("attempt 1 of 4 timed out after 20s; trying again in 5s", done.stdout)

    def test_a_failed_attempt_that_cannot_be_removed_is_not_built_on(self):
        done = self.clone("half", "ok", rm_fails="1")
        self.assertEqual(done.returncode, 1)
        self.assertEqual((len(self.updates), self.sleeps), (1, []))
        self.assertIn(f"::error title=submodule::{SUBMODULE}: attempt 1 of 4 timed out after 20s and could not be "
                      "removed", done.stdout)

    def test_the_pinned_commit_with_a_file_missing_fails_at_once(self):
        done = self.clone("partial")
        self.assertEqual(done.returncode, 1)
        self.assertEqual((len(self.updates), self.sleeps), (1, []))
        self.assertIn(f"::error title=submodule::{SUBMODULE} does not hold the files of the pinned {self.pinned}",
                      done.stdout)

    def test_another_commit_than_the_pinned_one_fails_at_once(self):
        done = self.clone("other")
        self.assertEqual(done.returncode, 1)
        self.assertEqual((len(self.updates), self.sleeps), (1, []))
        self.assertRegex(done.stdout, rf"::error title=submodule::{SUBMODULE} is at [0-9a-f]{{40}}, not at the pinned "
                                      rf"{self.pinned}")

    def test_a_missing_argument_or_a_path_that_is_no_submodule_clones_and_removes_nothing(self):
        (self.sdk / "src").mkdir()
        (self.sdk / "src/kept").write_text("x")
        self.commit(self.sdk)
        for args in ([], [str(self.sdk)], ["", SUBMODULE], [str(self.sdk), ""], [str(self.sdk), "src"],
                     [str(self.sdk), "."], [str(self.state / "none"), SUBMODULE]):
            with self.subTest(args=args):
                done = self.clone("ok", args=args)
                self.assertEqual(done.returncode, 2, done.stdout + done.stderr)
                self.assertEqual(self.updates, [])
                self.assertTrue((self.sdk / "src/kept").exists())

    def test_every_job_that_needs_cjson_clones_it_through_the_script(self):
        text = WORKFLOW.read_text()
        jobs = {}
        for part in re.split(r"(?m)^(?=  [\w-]+:$)", text)[1:]:
            name = part.split(":", 1)[0].strip()
            jobs[name] = re.findall(r"(?m)^ +run: (bash \S*scripts/submodule-bounded\.sh .*)$", part)
        self.assertEqual({name: runs for name, runs in jobs.items() if runs}, {
            "cli-tests": ['bash ../scripts/submodule-bounded.sh "$IDF_PATH" components/json/cJSON'],
            "firmware-checks": ['bash scripts/submodule-bounded.sh "$IDF_PATH" components/json/cJSON'],
            "eye-host-checks": ['bash scripts/submodule-bounded.sh "$IDF_PATH" components/json/cJSON'],
        })
        self.assertNotIn("submodule update", text)


if __name__ == "__main__":
    unittest.main()

"""The leader of a team tab (docs/joining.md) follows its builders with scripts/watch-builders.sh: it exits at the first
change the leader must act on, never on how a builder stands when it starts, and leaves no follower running."""
import os
from pathlib import Path
import re
import subprocess
import tempfile
import time
import unittest

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts/watch-builders.sh"

# `harness watch [--machine M] NAME --json` as Harness answers it: records its arguments and pid; refuses NAME when
# $STATE/NAME.refuse exists (prints its content, exits 1); else prints the lines in $STATE/NAME.lines, then, when
# $STATE/NAME.later exists, waits for $STATE/NAME.go and prints those lines too; then keeps following (sleeps until
# killed) when $STATE/NAME.hang exists, else ends, with the exit code in $STATE/NAME.exit (0 without it).
FAKE_HARNESS = """#!/bin/sh
echo "$*" >> "$STATE/calls"
name=$2; [ "$2" = --machine ] && name=$4
echo $$ >> "$STATE/pids"
[ -e "$STATE/$name.refuse" ] && { cat "$STATE/$name.refuse"; exit 1; }
cat "$STATE/$name.lines" 2>/dev/null
if [ -e "$STATE/$name.later" ]; then
  until [ -e "$STATE/$name.go" ]; do sleep 0.05; done
  cat "$STATE/$name.later"
fi
[ -e "$STATE/$name.hang" ] && exec sleep 60
exit "$(cat "$STATE/$name.exit" 2>/dev/null || echo 0)"
"""


# bash puts a job in its own process group from both sides of the fork; on macOS the job's side now and then fails and
# says this, while the parent's side has put it there (the tests check every follower ends).
SETPGID_NOTICE = re.compile(r": child setpgid \(\d+ to \d+\): Operation not permitted$")


def said(stderr):
    """The watcher's own lines on stderr, without bash's notice above."""
    return [text for text in stderr.splitlines() if not SETPGID_NOTICE.search(text)]


def line(event, **words):
    fields = ",".join(f'"{key}":"{value}"' for key, value in words.items())
    return '{"event":"%s"%s}' % (event, "," + fields if fields else "")


class WatchBuildersTests(unittest.TestCase):
    def fake_harness(self, state, follows, ends, refuses=None, exits=None):
        """The environment the watcher runs in, with the fake harness first on PATH and its own temporary folder;
        [follows] maps a builder's name to its watch lines, [ends] names the builders whose watch ends after them (the
        rest keep following), [refuses] maps a builder's name to what its refused watch prints, [exits] to the code its
        ended watch exits with."""
        bin_dir = state / "bin"
        bin_dir.mkdir()
        (state / "tmp").mkdir()
        (bin_dir / "harness").write_text(FAKE_HARNESS)
        (bin_dir / "harness").chmod(0o755)
        for name, lines in (follows or {}).items():
            (state / f"{name}.lines").write_text("".join(f"{text}\n" for text in lines))
            if name not in ends:
                (state / f"{name}.hang").touch()
        for name, text in (refuses or {}).items():
            (state / f"{name}.refuse").write_text(text)
        for name, code in (exits or {}).items():
            (state / f"{name}.exit").write_text(str(code))
        return {**os.environ, "PATH": f"{bin_dir}:{os.environ['PATH']}", "STATE": str(state),
                "TMPDIR": str(state / "tmp")}

    def followed(self, state):
        """Each `harness watch` the watcher started: its arguments and its pid."""
        calls = (state / "calls").read_text().splitlines() if (state / "calls").exists() else []
        pids = [int(pid) for pid in (state / "pids").read_text().split()] if (state / "pids").exists() else []
        return calls, pids

    def watch(self, *builders, follows=None, ends=(), refuses=None, exits=None):
        """Runs the watcher on [builders] to its end (fake_harness says what [follows], [ends], [refuses] and [exits]
        are)."""
        with tempfile.TemporaryDirectory() as state:
            state = Path(state).resolve()
            env = self.fake_harness(state, follows, ends, refuses, exits)
            done = subprocess.run(["bash", str(SCRIPT), *builders], cwd=state, env=env, stdin=subprocess.DEVNULL,
                                  capture_output=True, text=True, timeout=30)
            self.assertEqual(list((state / "tmp").iterdir()), [], "the watcher left its fifo")
            return done, *self.followed(state)

    def assertEnded(self, pids):
        # The followers are killed as the watcher exits; the system reaps them a moment later.
        deadline = time.monotonic() + 5
        for pid in pids:
            while True:
                try:
                    os.kill(pid, 0)
                except ProcessLookupError:
                    break
                self.assertLess(time.monotonic(), deadline, f"follower {pid} still runs")
                time.sleep(0.05)

    def test_how_a_builder_stands_at_the_start_never_fires_and_its_next_needs_person_does(self):
        done, _, pids = self.watch("ann", follows={"ann": [
            line("needs_person", question="first"), line("working"), line("needs_person", question="second")]})
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(done.stdout, "ann\t" + line("needs_person", question="second") + "\n")
        self.assertEnded(pids)

    def test_a_builders_words_that_quote_an_event_do_not_fire(self):
        quoted = '{"event":"working","ask":"say {\\"event\\":\\"held\\"}"}'
        done, _, pids = self.watch("ann", follows={"ann": [line("idle"), quoted, line("held", namedState="limit")]})
        self.assertEqual(done.stdout, "ann\t" + line("held", namedState="limit") + "\n")
        self.assertEnded(pids)

    def test_the_builder_that_changes_fires_and_every_follower_ends(self):
        # The first change ends the watch even before every follower has run `harness watch`, and a follower that never
        # started is killed with nothing lost: the tool is right. So bob changes only once ann's watch has started
        # (#5518).
        with tempfile.TemporaryDirectory() as state:
            state = Path(state).resolve()
            env = self.fake_harness(state, {"ann": [line("working")], "bob": [line("working")]}, ())
            (state / "bob.later").write_text(line("done") + "\n" + line("failed") + "\n")
            watcher = subprocess.Popen(["bash", str(SCRIPT), "ann", "bob"], cwd=state, env=env, text=True,
                                       stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
            try:
                deadline = time.monotonic() + 10
                while len(self.followed(state)[1]) < 2:
                    if watcher.poll() is not None:
                        self.fail(f"the watcher exited first: {watcher.communicate()[1]}")
                    self.assertLess(time.monotonic(), deadline,
                                    "ann's and bob's followers never both started their harness watch")
                    time.sleep(0.05)
                (state / "bob.go").touch()
                out, _ = watcher.communicate(timeout=30)
            finally:
                if watcher.poll() is None:
                    watcher.kill()
                    watcher.communicate()
            calls, pids = self.followed(state)
            self.assertEqual(out, "bob\t" + line("failed") + "\n")
            self.assertEqual(sorted(calls), ["watch ann --json", "watch bob --json"])
            self.assertEqual(len(pids), 2)
            self.assertEnded(pids)
            self.assertEqual(list((state / "tmp").iterdir()), [], "the watcher left its fifo")

    def test_a_builder_on_another_machine_is_watched_there_and_named_as_given(self):
        done, calls, pids = self.watch("bob@office", follows={"bob": [line("idle"), line("stopped")]})
        self.assertEqual(calls, ["watch --machine office bob --json"])
        self.assertEqual(done.stdout, "bob@office\t" + line("stopped") + "\n")
        self.assertEnded(pids)

    def test_a_watch_that_ends_says_so(self):
        done, _, _ = self.watch("ann", follows={"ann": [line("idle"), line("done")]}, ends={"ann"})
        self.assertEqual(done.stdout, 'ann\t{"event":"watch_ended"}\n')

    def test_a_watch_that_fails_after_it_started_says_it_ended(self):
        # A teammate already stopped: Harness says so and exits 4. A daemon lost while following: its error line comes
        # after the lines already followed, exit 1. Each watch had started, so the leader is told to look.
        for lines, code in (([line("stopped")], 4), ([line("idle"), '{"error":"FAILED","detail":"gone"}'], 1)):
            done, _, _ = self.watch("ann", follows={"ann": lines}, ends={"ann"}, exits={"ann": code})
            self.assertEqual((done.stdout, done.returncode), ('ann\t{"event":"watch_ended"}\n', 0), done.stderr)

    def test_a_refused_name_is_named_and_the_others_are_still_followed(self):
        # Harness refuses a name it does not know with one JSON error line and a non-zero exit (UNKNOWN_HARNESS).
        refusal = '{"error":"UNKNOWN_HARNESS","detail":"No harness named \\"ann\\" on this machine."}\n'
        with tempfile.TemporaryDirectory() as state:
            state = Path(state).resolve()
            env = self.fake_harness(state, {"bob": [line("working")]}, (), {"ann": refusal})
            (state / "bob.later").write_text(line("stopped") + "\n")
            with open(state / "err", "w") as err:
                watcher = subprocess.Popen(["bash", str(SCRIPT), "ann", "bob"], cwd=state, env=env, text=True,
                                           stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=err)
                try:
                    named = 'ann: watch refused: UNKNOWN_HARNESS: No harness named "ann" on this machine.'
                    deadline = time.monotonic() + 10
                    while named not in (state / "err").read_text() and watcher.poll() is None:
                        self.assertLess(time.monotonic(), deadline, "the refusal was never named")
                        time.sleep(0.05)
                    (state / "bob.go").touch()
                    out, _ = watcher.communicate(timeout=30)
                finally:
                    if watcher.poll() is None:
                        watcher.kill()
                        watcher.communicate()
            self.assertEqual(said((state / "err").read_text()), [named])
            self.assertEqual(out, "bob\t" + line("stopped") + "\n")
            self.assertEqual(watcher.returncode, 0)
            self.assertEqual(list((state / "tmp").iterdir()), [], "the watcher left its fifo")
            self.assertEnded(self.followed(state)[1])

    def test_a_watcher_whose_every_name_is_refused_says_so_and_fails(self):
        # bob's watch exits non-zero with no error line: refused too, by its exit code.
        done, _, pids = self.watch("ann", "bob@office", refuses={
            "ann": '{"error":"UNKNOWN_HARNESS","detail":"No harness named \\"ann\\" on this machine."}\n',
            "bob": ""})
        self.assertEqual(done.stdout, "")
        self.assertEqual(done.returncode, 1)
        self.assertEqual(sorted(said(done.stderr)), [
            'ann: watch refused: UNKNOWN_HARNESS: No harness named "ann" on this machine.',
            "bob@office: watch refused: exit 1"])
        self.assertEqual(len(pids), 2)
        self.assertEnded(pids)

    def test_a_watcher_stopped_while_it_waits_leaves_no_follower(self):
        # The leader stops the watcher and starts another each time a builder becomes busy or free (docs/joining.md).
        with tempfile.TemporaryDirectory() as state:
            state = Path(state).resolve()
            env = self.fake_harness(state, {"ann": [line("working")], "bob": [line("idle")]}, ())
            watcher = subprocess.Popen(["bash", str(SCRIPT), "ann", "bob"], cwd=state, env=env, text=True,
                                       stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
            try:
                deadline = time.monotonic() + 10
                while len(self.followed(state)[1]) < 2:
                    self.assertLess(time.monotonic(), deadline, "the followers never started")
                    time.sleep(0.05)
                watcher.terminate()
                out, _ = watcher.communicate(timeout=10)
            finally:
                if watcher.poll() is None:
                    watcher.kill()
                    watcher.communicate()
            self.assertEqual(out, "")
            self.assertEqual(list((state / "tmp").iterdir()), [], "the watcher left its fifo")
            self.assertEnded(self.followed(state)[1])

    def test_no_builder_is_a_usage_error(self):
        done, calls, _ = self.watch()
        self.assertEqual(done.returncode, 2)
        self.assertIn("usage:", done.stderr)
        self.assertEqual(calls, [])


if __name__ == "__main__":
    unittest.main()

"""A night from the person's own computer: whatever happens to it, their decisions are not left on the server."""

import json
import os
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

import made_up

# Another computer's processes: the signals of this one do not reach them, and its end does not end them.
SSH = """#!{python}
import json, os, subprocess, sys
with open({asked!r}, "a") as file:
    file.write(json.dumps(sys.argv[1:]) + chr(10))
if os.path.exists({off!r}):
    sys.exit(255)
there = subprocess.Popen(["bash", "-c", sys.argv[-1]], start_new_session=True, stdout=subprocess.PIPE)
for line in there.stdout:
    sys.stdout.buffer.write(line)
sys.exit(there.wait())
"""
# As nightly.py does it: a copy of its own, one line at its end, and gone also when it is told to stop.
NIGHTLY = """
import json, os, pathlib, shutil, signal, sys, time
folder = pathlib.Path(sys.argv[1]); work = folder / "work"; work.mkdir(parents=True)
def stop(*_):
    shutil.rmtree(work); (folder / "stopped").touch(); sys.exit(1)
signal.signal(signal.SIGTERM, stop)
(work / "decisions.jsonl").write_bytes(sys.stdin.buffer.read())
how = pathlib.Path("how").read_text()
if how == "killed": os.kill(os.getpid(), signal.SIGKILL)
if how == "long": time.sleep(600)
print(json.dumps({"did": how, "asked": sys.argv[1:], "bytes": (work / "decisions.jsonl").stat().st_size}))
shutil.rmtree(work)
sys.exit(how == "failed")
"""


class Night(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name).resolve()
        self.server, self.data = self.root / "server", self.root / "data"
        python = self.server / "home/venv/bin/python"
        python.parent.mkdir(parents=True)
        python.symlink_to(sys.executable)
        (self.server / "nightly.py").write_text(NIGHTLY)
        self.asked, self.off = self.root / "asked", self.root / "off"
        ssh = self.root / "bin" / "ssh"
        ssh.parent.mkdir()
        ssh.write_text(SSH.format(python=sys.executable, asked=str(self.asked), off=str(self.off)))
        ssh.chmod(0o755)
        self.log = self.data / "chief" / "0123456789abcdef" / "decisions.jsonl"
        self.log.parent.mkdir(parents=True)
        made_up.write(self.log, count=30)
        self.theirs = self.server / "people" / "0123456789abcdef"

    def start(self, how, *arguments):
        (self.server / "how").write_text(how)
        env = {**os.environ, "PATH": f"{self.root / 'bin'}:{os.environ['PATH']}", "ADAPTER_DATA_DIR": str(self.data)}
        return subprocess.Popen(
            [Path(__file__).with_name("night.sh"), *(arguments or [f"root@server:{self.server}"])],
            env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, start_new_session=True,
            # A script's background job ignores this signal, and all it starts with it: then nothing here could be stopped.
            preexec_fn=lambda: signal.signal(signal.SIGINT, signal.SIG_DFL),
        )

    def night(self, how, *arguments):
        with self.start(how, *arguments) as run:
            out, err = run.communicate(timeout=60)
        return run.returncode, out, err

    def test_the_numbers_come_back_and_the_decisions_do_not_stay(self):
        before = self.log.read_bytes()
        code, out, err = self.night("the new one is in use")
        told = json.loads(out)
        self.assertEqual((code, told["did"], told["bytes"]), (0, "the new one is in use", len(before)), err)
        self.assertEqual(told["asked"][:2], ["people/0123456789abcdef", "--zone"])
        self.assertRegex(told["asked"][2], r"^[A-Z]\w+(/\w+)*$")
        self.assertFalse((self.theirs / "work").exists())
        self.assertEqual(self.log.read_bytes(), before)
        kept = self.log.with_name("night.log")
        self.assertRegex(kept.read_text(), r"^\d{4}-\d\d-\d\d \{.*\}\n$")
        self.assertEqual(kept.stat().st_mode & 0o077, 0)
        self.night("again")
        self.assertEqual(len(kept.read_text().splitlines()), 2)
        # Their words are in no command: a server lists those to everyone on it.
        self.assertNotIn("Lantern", self.asked.read_text())

    def test_a_file_of_ones_own_gets_no_line_beside_it(self):
        calls = self.root / "calls" / "calls.jsonl"
        calls.parent.mkdir()
        made_up.write(calls, count=5)
        code, out, _ = self.night("recalled", f"root@server:{self.server}", str(calls))
        self.assertEqual((code, json.loads(out)["did"], [path.name for path in calls.parent.iterdir()]), (0, "recalled", ["calls.jsonl"]))
        self.assertFalse(self.log.with_name("night.log").exists())

    def test_a_night_that_fails_is_a_failure_here(self):
        code, out, _ = self.night("failed")
        self.assertEqual((code, json.loads(out)["did"], (self.theirs / "work").exists()), (1, "failed", False))

    def test_one_that_is_killed_there_leaves_nothing(self):
        """As by a server that is out of memory: nightly.py cannot clean up after itself."""
        code, _, _ = self.night("killed")
        self.assertEqual((code != 0, (self.theirs / "work").exists()), (True, False))

    def test_stopped_here_it_stops_there(self):
        run = self.start("long")
        while not (self.theirs / "work" / "decisions.jsonl").exists():
            time.sleep(0.01)
        os.killpg(run.pid, signal.SIGINT)
        run.communicate(timeout=60)
        self.assertNotEqual(run.returncode, 0)
        self.assertTrue((self.theirs / "stopped").exists())
        self.assertFalse((self.theirs / "work").exists())

    def test_a_server_that_does_not_answer_is_said(self):
        self.off.touch()
        code, _, err = self.night("the new one is in use")
        self.assertNotEqual(code, 0)
        self.assertIn("cannot be reached", err)

    def test_what_it_cannot_know_it_asks(self):
        for arguments, said in ((["server"], "say where it learns"), ([f"root@server:{self.server}; rm -rf x"], "not a folder"), ([f"root@server:{self.server}", str(self.root / "none")], "no decisions")):
            code, _, err = self.night("", *arguments)
            self.assertEqual(code, 1)
            self.assertIn(said, err)
        other = self.data / "chief" / "fedcba9876543210" / "decisions.jsonl"
        other.parent.mkdir()
        other.write_text("{}")
        self.assertIn("2 logs of decisions", self.night("")[2])
        self.assertFalse(self.asked.exists())


if __name__ == "__main__":
    unittest.main()

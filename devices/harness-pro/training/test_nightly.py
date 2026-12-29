"""A night keeps what is better, leaves the rest as it was, and leaves none of the person's words behind."""

import contextlib
import io
import json
import os
import stat
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

import made_up
import nightly

ZONE = "Asia/Ho_Chi_Minh"
HERE = Path(__file__).parent


class ANight(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name).resolve()
        # A lock of its own: a real night may be running here, and would hold these up until it ends.
        here = mock.patch.object(nightly, "HERE", self.root)
        here.start()
        self.addCleanup(here.stop)
        self.folder = self.root / "people" / "one"
        self.decisions = self.root / "decisions.jsonl"
        made_up.write(self.decisions, count=200)
        self.asked = []

    def night(self, new=30, in_use=20, fails=None, count=None, held=40, chief=18, **options):
        """A night with a stand-in for the two scripts that need the model. `new` and `in_use` are what each has right."""

        def run(name, *arguments, work):
            self.asked.append((name, [str(argument) for argument in arguments]))
            if fails and fails[0] == name:
                raise fails[1]
            if name == "train.py":
                (work / "new").mkdir()
                (work / "new" / "weights").write_text(f"right {new} times")
                return ""
            adapters = [argument for before, argument in zip(self.asked[-1][1], self.asked[-1][1][1:]) if before == "--adapter"]
            right = dict(zip(adapters, [new, in_use])) | {"Chief's pick": chief, "always the first": chief - 1, "the most common": chief + 1}
            return json.dumps({"held": held, "right": right}) + "\n"

        if count is not None:
            made_up.write(self.decisions, count=count)
        with self.decisions.open("rb") as decisions, contextlib.redirect_stdout(io.StringIO()) as out:
            code = nightly.night(self.folder, ZONE, decisions=decisions, run=options.pop("run", run), **options)
        line = json.loads((self.folder / "runs.jsonl").read_text().splitlines()[-1])
        self.assertEqual(json.loads(out.getvalue()), line)
        self.assertFalse((self.folder / "work").exists())
        return code, line

    def in_use(self):
        adapter = self.folder / "adapter" / "weights"
        return adapter.read_text() if adapter.exists() else None


class Night(ANight):
    def test_the_first_is_used_when_it_beats_what_needs_no_model(self):
        code, line = self.night(new=20)
        self.assertEqual((code, line["did"], self.in_use()), (0, "the new one is in use", "right 20 times"))
        self.assertEqual(line["right"], {"new": 20, "in use": None, "Chief's pick": 18, "always the first": 17, "the most common": 19})

    def test_it_is_not_used_when_any_of_them_is_as_good(self):
        code, line = self.night(new=19)
        self.assertEqual((code, self.in_use()), (0, None))
        self.assertIn("nothing changed", line["did"])

    def test_a_new_one_takes_the_place_only_when_it_is_right_more_often(self):
        self.night(new=30)
        for new, in_use, stays in ((29, 30, "right 30 times"), (30, 30, "right 30 times"), (31, 30, "right 31 times")):
            made_up.write(self.decisions, count=200, seed=new * 7 + in_use)
            self.night(new=new, in_use=in_use)
            self.assertEqual(self.in_use(), stays)
        self.assertEqual(len(list(self.folder.glob("adapter-*"))), 1)

    def test_the_same_decisions_again_do_no_work(self):
        self.night()
        before, self.asked = self.in_use(), []
        code, line = self.night(new=99)
        self.assertEqual((code, line["did"], self.asked, self.in_use()), (0, "nothing new", [], before))

    def test_the_same_decisions_after_a_failure_are_tried_again(self):
        self.night(fails=("train.py", nightly.Stopped("train.py failed")))
        self.assertEqual(self.night()[1]["did"], "the new one is in use")

    def test_too_few_decisions_train_nothing(self):
        code, line = self.night(count=60)
        self.assertEqual((code, line["did"], self.asked), (0, "not enough yet, 12 of 20 held out", []))

    def test_too_few_that_no_adapter_has_seen_change_nothing(self):
        """The one in use may have learned from some of the held-out, which leaves fewer to compare on."""
        self.night(new=19, held=19, chief=5)
        self.assertIsNone(self.in_use())

    def test_a_failure_leaves_the_one_in_use_and_says_which(self):
        self.night(new=30)
        for error, said in (
            (nightly.Stopped("train.py failed"), "nothing changed: train.py failed"),
            (ValueError("Open the beta to everyone tonight?"), "nothing changed: ValueError at test_nightly.py:"),
        ):
            made_up.write(self.decisions, count=200, seed=len(said))
            code, line = self.night(fails=("train.py", error))
            self.assertEqual((code, self.in_use()), (1, "right 30 times"))
            self.assertTrue(line["did"].startswith(said), line)

    def test_an_error_never_tells_their_words(self):
        with contextlib.redirect_stderr(io.StringIO()) as err:
            self.night(fails=("score.py", ValueError("Open the beta to everyone tonight?")))
        self.assertNotIn("beta", (self.folder / "runs.jsonl").read_text() + err.getvalue())

    def test_what_a_dead_run_left_is_removed(self):
        (self.folder / "work" / "new").mkdir(parents=True)
        (self.folder / "work" / "new" / "weights").write_text("half of an adapter")
        self.night(new=30)
        self.assertEqual(self.in_use(), "right 30 times")

    def test_the_folder_is_theirs_alone(self):
        self.folder.mkdir(parents=True, mode=0o755)
        self.night()
        for path in [self.folder, *self.folder.rglob("*")]:
            self.assertEqual(stat.S_IMODE(path.lstat().st_mode) & 0o077 if not path.is_symlink() else 0, 0, path)

    def test_their_own_file_stays(self):
        before = self.decisions.read_bytes()
        self.night()
        self.assertEqual(self.decisions.read_bytes(), before)

    def test_no_words_of_theirs_are_kept(self):
        self.night()
        kept = "".join(path.read_text() for path in self.folder.rglob("*") if path.is_file())
        for word in ("Release", "Lantern", "checks pass"):
            self.assertIn(word, self.decisions.read_text())
            self.assertNotIn(word, kept)

    def test_little_disk_is_a_reason_to_stop(self):
        with mock.patch.object(nightly.shutil, "disk_usage", return_value=mock.Mock(free=1e9)):
            code, line = self.night()
        self.assertEqual((code, line["did"], self.asked), (1, "nothing changed: less than 5 GB free", []))


class ForReal(ANight):
    """The real processes, with a script that never ends in place of train.py."""

    def test_a_run_that_takes_too_long_is_ended_with_all_it_started(self):
        (self.root / "train.py").write_text(
            "import os, subprocess, sys, time\n"
            "child = subprocess.Popen(['sleep', '600'])\n"
            f"open({str(self.root / 'started')!r}, 'w').write(f'{{os.getpid()}} {{child.pid}}')\n"
            "time.sleep(600)\n"
        )
        code, line = self.night(minutes=0.02, run=nightly.script)
        self.assertEqual((code, line["did"]), (1, "nothing changed: out of time, after 0.02 minutes"))
        for pid in map(int, (self.root / "started").read_text().split()):
            with self.assertRaises(ProcessLookupError):
                for _ in range(200):
                    os.kill(pid, 0)
                    time.sleep(0.01)

    def test_a_script_sees_no_network_and_writes_in_the_work_folder(self):
        (self.root / "look.py").write_text("import json, os, tempfile\nprint(json.dumps({'offline': os.environ['HF_HUB_OFFLINE'], 'cache': os.environ['HF_DATASETS_CACHE'], 'temporary': tempfile.gettempdir()}))")
        work = self.root / "work"
        work.mkdir()
        self.assertEqual(json.loads(nightly.script("look.py", work=work)), {"offline": "1", "cache": str(work), "temporary": str(work)})

    def test_two_at_once_take_turns(self):
        """The second starts once the first is done: both leave their line, and neither removes the other's work."""
        # A process each, as they are: a lock is a process's.
        script = (
            "import sys, pathlib; sys.path.insert(0, sys.argv[1]); import nightly\n"
            "import test_nightly, json, time\n"
            "marks = nightly.HERE = pathlib.Path(sys.argv[3])\n"
            "def run(name, *arguments, work):\n"
            "    mark = marks / 'inside'\n"
            "    mark.touch(exist_ok=False)\n"
            "    time.sleep(0.1)\n"
            "    mark.unlink()\n"
            "    if name == 'train.py': (work / 'new').mkdir(); return ''\n"
            "    return json.dumps({'held': 40, 'right': {str(work / 'new'): 30, 'pick': 18}})\n"
            "sys.exit(nightly.night(pathlib.Path(sys.argv[2]), 'UTC', run=run))\n"
        )
        folders = [self.root / "people" / name for name in ("one", "two")]
        with self.decisions.open("rb") as one, self.decisions.open("rb") as two:
            started = [subprocess.Popen([sys.executable, "-c", script, HERE, folder, self.root], stdin=given, stdout=subprocess.DEVNULL) for folder, given in zip(folders, (one, two))]
            self.assertEqual([process.wait(60) for process in started], [0, 0])
        for folder in folders:
            self.assertEqual(json.loads((folder / "runs.jsonl").read_text())["did"], "the new one is in use")


if __name__ == "__main__":
    unittest.main()

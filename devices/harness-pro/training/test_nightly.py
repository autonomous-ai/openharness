"""A night keeps what is better, has it used only once that is sure, and leaves none of the person's words behind."""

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
from score import CHIEF, RECALLED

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

    def night(self, new=30, before=20, recalled=20, fails=None, count=None, held=40, others=10, seed=None, **options):
        """A night with a stand-in for the two scripts that need the model. The numbers are what each has right: of the same
        calls from the first on, so that whichever has more had every one of the other's too."""

        def run(name, *arguments, work):
            self.asked.append((name, [str(argument) for argument in arguments]))
            if fails and fails[0] == name:
                raise fails[1]
            if name == "train.py":
                (work / "new").mkdir()
                (work / "new" / "weights").write_text(f"right {new} times")
                return ""
            adapters = [argument for option, argument in zip(self.asked[-1][1], self.asked[-1][1][1:]) if option == "--adapter"]
            right = dict(zip(adapters, [new, before])) | {CHIEF: recalled, RECALLED: recalled, "always the first": others, "the most common": others + 1}
            return json.dumps({"held": held, "marks": {name: "1" * count + "0" * (held - count) for name, count in right.items()}}) + "\n"

        if count or seed:
            made_up.write(self.decisions, count=count or 200, seed=seed or 1)
        with self.decisions.open("rb") as decisions, contextlib.redirect_stdout(io.StringIO()) as out:
            code = nightly.night(self.folder, ZONE, decisions=decisions, run=options.pop("run", run), **options)
        line = json.loads((self.folder / "runs.jsonl").read_text().splitlines()[-1])
        self.assertEqual(out.getvalue(), f"{line['did']}: {line['used']} is used\n")
        self.assertFalse((self.folder / "work").exists())
        return code, line

    def kept(self):
        adapter = self.folder / "adapter" / "weights"
        return adapter.read_text() if adapter.exists() else None


class Night(ANight):
    def test_one_that_is_surely_better_is_used(self):
        code, line = self.night(new=26, recalled=20)
        self.assertEqual((code, self.kept(), line["used"]), (0, "right 26 times", "trained"))
        self.assertEqual(line["did"], "recalled 20, trained 26 of the same 40 calls (6 to 0, p 0.03)")

    def test_one_that_is_better_by_what_may_be_luck_is_kept_and_not_used(self):
        _, line = self.night(new=25, recalled=20)
        self.assertEqual((self.kept(), line["used"]), ("right 25 times", "recalled"))
        self.assertIn("(5 to 0, p 0.06)", line["did"])

    def test_one_that_is_surely_worse_than_recalling_is_kept_as_the_best_there_is_and_not_used(self):
        """What comes after it has to beat it, and it may be the better one some day."""
        _, line = self.night(new=15, recalled=30)
        self.assertEqual((self.kept(), line["used"]), ("right 15 times", "recalled"))
        self.assertIn("(0 to 15, p 0.00)", line["did"])

    def test_one_that_is_worse_than_what_needs_no_model_is_not_kept(self):
        _, line = self.night(new=11, others=10)
        self.assertEqual((self.kept(), line["used"], line["kept"]), (None, "recalled", False))

    def test_the_best_that_was_trained_is_the_one_that_is_held_against_recalling(self):
        self.night(new=30)
        for number, (new, before, stays) in enumerate(((29, 30, "right 30 times"), (30, 30, "right 30 times"), (31, 30, "right 31 times")), 2):
            _, line = self.night(new=new, before=before, seed=number)
            self.assertEqual((self.kept(), line["used"]), (stays, "trained"))
            self.assertIn(f"trained {max(new, before)} of", line["did"])
        self.assertEqual(len(list(self.folder.glob("adapter-*"))), 1)

    def test_recalling_is_used_again_once_it_is_as_good(self):
        """The newest calls are others each night, and recalling has more to go by each day."""
        self.assertEqual(self.night(new=30, recalled=20)[1]["used"], "trained")
        self.assertEqual(self.night(new=30, before=29, recalled=28, seed=2)[1]["used"], "recalled")

    def test_the_same_decisions_again_do_no_work(self):
        self.night()
        before, self.asked = self.kept(), []
        code, line = self.night(new=40)
        self.assertEqual((code, line["did"], line["used"], self.asked, self.kept()), (0, "nothing new", "trained", [], before))

    def test_the_same_decisions_after_a_failure_are_tried_again(self):
        self.night(fails=("train.py", nightly.Stopped("train.py failed")))
        self.assertEqual(self.night()[1]["used"], "trained")

    def test_too_few_decisions_train_nothing(self):
        code, line = self.night(count=60)
        self.assertEqual((code, line["did"], line["used"], self.asked), (0, "not enough yet, 12 of 20 calls held out", "recalled", []))

    def test_too_few_that_no_adapter_has_seen_change_nothing(self):
        """The one from before may have learned from some of the held-out, which leaves fewer to compare on."""
        _, line = self.night(new=19, held=19, recalled=5)
        self.assertEqual((self.kept(), line["used"], line["did"]), (None, "recalled", "not enough yet, 19 of 20 calls that no adapter has seen"))

    def test_a_night_that_fails_leaves_all_as_it_was_and_says_why(self):
        self.night(new=30)
        for number, (error, said) in enumerate((
            (nightly.Stopped("train.py failed"), "nothing changed, train.py failed"),
            (ValueError("Open the beta to everyone tonight?"), "nothing changed, ValueError at test_nightly.py:"),
        ), 2):
            code, line = self.night(fails=("train.py", error), seed=number)
            self.assertEqual((code, self.kept(), line["used"]), (1, "right 30 times", "trained"))
            self.assertTrue(line["did"].startswith(said), line)

    def test_an_error_never_tells_their_words(self):
        with contextlib.redirect_stderr(io.StringIO()) as err:
            self.night(fails=("score.py", ValueError("Open the beta to everyone tonight?")))
        self.assertNotIn("beta", (self.folder / "runs.jsonl").read_text() + err.getvalue())

    def test_what_a_dead_run_left_is_removed(self):
        (self.folder / "work" / "new").mkdir(parents=True)
        (self.folder / "work" / "new" / "weights").write_text("half of an adapter")
        self.night(new=30)
        self.assertEqual(self.kept(), "right 30 times")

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
        self.assertEqual((code, line["did"], self.asked), (1, "nothing changed, less than 5 GB free", []))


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
        self.assertEqual((code, line["did"]), (1, "nothing changed, out of time, after 0.02 minutes"))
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
            "    return json.dumps({'held': 40, 'marks': {str(work / 'new'): '1' * 30 + '0' * 10, 'recalled': '1' * 18 + '0' * 22, 'always the first': '0' * 40}})\n"
            "sys.exit(nightly.night(pathlib.Path(sys.argv[2]), 'UTC', run=run))\n"
        )
        folders = [self.root / "people" / name for name in ("one", "two")]
        with self.decisions.open("rb") as one, self.decisions.open("rb") as two:
            started = [subprocess.Popen([sys.executable, "-c", script, HERE, folder, self.root], stdin=given, stdout=subprocess.DEVNULL) for folder, given in zip(folders, (one, two))]
            self.assertEqual([process.wait(60) for process in started], [0, 0])
        for folder in folders:
            self.assertEqual(json.loads((folder / "runs.jsonl").read_text())["used"], "trained")


if __name__ == "__main__":
    unittest.main()

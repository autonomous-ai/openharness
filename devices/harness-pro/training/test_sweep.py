"""The sweep uses each card for one run at a time, ends, shows what failed beside what did not, and leaves a person's
newest calls, and their words, out of it."""

import contextlib
import io
import os
import signal
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest import mock

import made_up
import nightly
import sweep
from dataset import read, split

ZONE = "Asia/Ho_Chi_Minh"


class Sweep(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.folder = self.root / "home" / "sweep"
        for what, name, value in (
            (sweep, "FOLDER", self.folder), (sweep, "HERE", self.root), (nightly, "HERE", self.root), (sweep, "fetch", mock.Mock()),
            (sweep, "room", mock.Mock(return_value=25)), (sweep, "CARDS", 2),
        ):
            patch = mock.patch.object(what, name, value)
            patch.start()
            self.addCleanup(patch.stop)

    def sweep(self, run=None, **options):
        with contextlib.redirect_stderr(io.StringIO()), mock.patch.object(sweep, "run", run or sweep.run):
            return sweep.sweep(**options)

    def theirs(self, count=200):
        path = self.root / "decisions.jsonl"
        made_up.write(path, count=count)
        return path

    def result(self, after=30):
        return {"held": 40, "before": 20, "after": after, "without": {"Chief's pick": 18}, "minutes": 2.0, "gb": 11}

    def test_a_card_has_one_run_at_a_time_and_none_stands_idle(self):
        busy, lock, most = set(), threading.Lock(), [0]

        def run(base, method, person, zone, card):
            with lock:
                self.assertNotIn(card, busy)
                busy.add(card)
                most[0] = max(most[0], len(busy))
            time.sleep(0.005)
            with lock:
                busy.remove(card)
            return self.result()

        tried, people, results = self.sweep(run)
        self.assertEqual((len(results), most[0]), (len(tried) * len(people), 2))

    def test_one_that_fails_is_a_line_in_the_table(self):
        text = sweep.table(*self.sweep(lambda base, method, *_: {"failed": "out of memory"} if method == "dpo" else self.result()))
        self.assertEqual(text.count("failed: out of memory"), 3)
        self.assertIn("90 of 120, 75% (67% to 82%)", text)
        self.assertIn("Chief's pick", text)

    def test_what_has_not_begun_in_time_is_left_out(self):
        with mock.patch.object(sweep, "ALL_MINUTES", -1):
            text = sweep.table(*self.sweep(lambda *_: self.fail("it began")))
        self.assertIn("no time left", text)

    def test_their_newest_fifth_has_no_part_in_it(self):
        path, seen = self.theirs(), []

        def run(base, method, person, zone, card):
            seen.append((person.name, person.read_text()))
            return self.result()

        with path.open("rb") as theirs:
            tried, *_ = self.sweep(run, zone=ZONE, theirs=theirs)
        self.assertEqual({method for _, method in tried}, {"sft"})
        train, newest = split(read(path)[0])
        self.assertEqual(len({name for name, _ in seen}), 3)
        for _, text in seen:
            for question in newest:
                self.assertNotIn(f'"{question.id}"', text)
        # Each was how the log stood at a moment: the first is all but the newest fifth, and each has less than the last.
        sizes = [len({line.split('"')[3] for line in text.splitlines()}) for _, text in sorted(dict(seen).items())]
        self.assertEqual(sizes, [160, 128, 103])

    def test_nothing_of_theirs_is_left_also_when_it_fails(self):
        def fails(*_):
            raise RuntimeError("it broke")

        for run in (lambda *_: self.result(), fails):
            with self.theirs().open("rb") as theirs, contextlib.suppress(RuntimeError):
                self.sweep(run, zone=ZONE, theirs=theirs)
            self.assertFalse(self.folder.exists())

    def test_a_script_that_fails_says_why_but_none_of_their_words(self):
        (self.root / "train.py").write_text("raise ValueError('Open the beta tonight?')")
        self.folder.mkdir(parents=True)
        person = self.folder / "person1.jsonl"
        self.assertIn("ValueError: Open the beta tonight?", sweep.run("Qwen/Qwen3.5-4B@1", "sft", person, None, 0)["failed"])
        self.assertEqual(sweep.run("Qwen/Qwen3.5-4B@1", "sft", person, ZONE, 0)["failed"], "train.py: ValueError")

    def test_when_it_is_stopped_what_it_started_is_too(self):
        (self.root / "train.py").write_text(f"import os, pathlib, time\npathlib.Path({str(self.root)!r}, f'started {{os.getpid()}}').touch()\ntime.sleep(600)")

        def stop_once_both_run():
            while len(list(self.root.glob("started *"))) < 2:
                time.sleep(0.01)
            os.kill(os.getpid(), signal.SIGTERM)

        self.addCleanup(signal.signal, signal.SIGTERM, signal.signal(signal.SIGTERM, nightly.stop("stopped")))
        threading.Thread(target=stop_once_both_run, daemon=True).start()
        with self.assertRaises(nightly.Stopped), self.theirs().open("rb") as theirs:
            self.sweep(zone=ZONE, theirs=theirs)
        self.assertEqual((sweep.RUNNING, self.folder.exists()), (set(), False))
        for started in self.root.glob("started *"):
            with self.assertRaises(ProcessLookupError):
                os.kill(int(started.name.split()[1]), 0)


if __name__ == "__main__":
    unittest.main()

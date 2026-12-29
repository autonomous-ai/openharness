"""The sweep uses each card for one run at a time, ends, and shows what failed beside what did not."""

import contextlib
import io
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest import mock

import sweep


class Sweep(unittest.TestCase):
    def sweep(self, run, cards=2, quick=False):
        with (
            tempfile.TemporaryDirectory() as folder,
            mock.patch.object(sweep, "FOLDER", Path(folder)),
            mock.patch.object(sweep, "run", run),
            mock.patch.object(sweep, "fetch"),
            mock.patch.object(sweep, "room", return_value=25),
            mock.patch.object(sweep, "CARDS", cards),
            contextlib.redirect_stderr(io.StringIO()),
        ):
            return sweep.sweep(quick)

    def result(self, after=30, **more):
        return {"held": 40, "before": 20, "after": after, "without": {"Chief's pick": 18}, "minutes": 2.0, "gb": 11, **more}

    def test_a_card_has_one_run_at_a_time_and_none_stands_idle(self):
        busy, lock, most = set(), threading.Lock(), [0]

        def run(base, method, person, card):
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
        def run(base, method, person, card):
            return {"failed": "out of memory"} if method == "dpo" else self.result()

        text = sweep.table(*self.sweep(run))
        self.assertEqual(text.count("failed: out of memory"), 3)
        self.assertIn("90 of 120, 75% (67% to 82%)", text)
        self.assertIn("Chief's pick", text)

    def test_what_has_not_begun_in_time_is_left_out(self):
        with mock.patch.object(sweep, "ALL_MINUTES", -1):
            text = sweep.table(*self.sweep(lambda *_: self.fail("it began")))
        self.assertIn("no time left", text)

    def test_a_script_that_fails_says_why_and_where(self):
        with tempfile.TemporaryDirectory() as folder, mock.patch.object(sweep, "FOLDER", Path(folder)), mock.patch.object(sweep, "HERE", Path(folder)):
            Path(folder, "train.py").write_text("raise RuntimeError('CUDA out of memory')")
            failed = sweep.run("Qwen/Qwen3.5-4B@1", "sft", Path(folder, "person1.jsonl"), 1)["failed"]
        self.assertIn("RuntimeError: CUDA out of memory", failed)
        self.assertIn("Qwen3.5-4B-sft-person1.log", failed)


if __name__ == "__main__":
    unittest.main()

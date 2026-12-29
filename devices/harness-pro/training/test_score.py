"""A score says what it knows, and says so when that is nothing yet."""

import json
import subprocess
import sys
import tempfile
import unittest
from dataclasses import replace
from pathlib import Path

import made_up
from dataset import read, split
from score import ENOUGH, interval, right, said, table, unseen, without_a_model


class Score(unittest.TestCase):
    def setUp(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder, "decisions.jsonl")
            made_up.write(path, count=200)
            self.train, self.held = split(read(path)[0])

    def test_the_interval_is_wilsons(self):
        """Against values worked out by hand from the formula, and the ends where a plain one breaks."""
        for (right, asked), (low, high) in {(14, 20): (0.481, 0.855), (30, 40): (0.598, 0.858), (0, 20): (0, 0.161), (20, 20): (0.839, 1)}.items():
            self.assertAlmostEqual(interval(right, asked)[0], low, places=3)
            self.assertAlmostEqual(interval(right, asked)[1], high, places=3)

    def test_few_decisions_give_no_number(self):
        self.assertEqual(said(ENOUGH - 1, ENOUGH - 1), f"not enough yet, {ENOUGH - 1} of {ENOUGH}")
        self.assertEqual(said(30, 40), "30 of 40, 75% (60% to 86%)")

    def test_a_kind_with_few_says_so_beside_one_with_enough(self):
        text = table(self.held, {"Chief's pick": [question.pick for question in self.held]})
        kinds = {line.rstrip(":"): said for line, said in zip(text.splitlines(), text.splitlines()[1:]) if line.endswith(":")}
        self.assertTrue(kinds)
        for kind, said_of_it in kinds.items():
            asked = sum(question.asked["kind"] == kind for question in self.held)
            self.assertEqual("not enough yet" in said_of_it, asked < ENOUGH, kind)

    def test_the_baselines(self):
        baselines = without_a_model(self.train, self.held)
        self.assertEqual(right(self.held, baselines["always the first"]), sum(question.call == 0 for question in self.held))
        self.assertEqual(right(self.held, baselines["Chief's pick"]), sum(question.pick == question.call for question in self.held))

    def test_the_most_common_is_that_of_the_older_calls_and_one_the_decision_has(self):
        def question(call, options):
            return replace(self.held[0], call=call, asked={**self.held[0].asked, "options": options})

        three = ["Now", "Later", "Never"]
        older = [question(call, three) for call in (2, 2, 2, 1, 1, 0)]
        held = [question(0, three), question(0, three), question(0, ["Yes", "No"])]
        self.assertEqual(without_a_model(older, held)["the most common"], [2, 2, 1])

    def test_an_adapter_is_not_scored_on_what_it_learned_from(self):
        """The one in use learned from the tenth of the held-out calls, and the new one from none of them."""
        trained = [{"to": self.train[-1].at.isoformat()}, {"to": self.held[9].at.isoformat()}]
        self.assertEqual(unseen(self.held, trained[:1]), self.held)
        self.assertEqual(unseen(self.held, trained), self.held[10:])

    def test_no_pick_is_a_wrong_pick(self):
        self.assertEqual(right(self.held, [None for _ in self.held]), 0)

    def test_chiefs_own_share_needs_no_model_and_prints_no_words(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder, "decisions.jsonl")
            made_up.write(path, count=200)
            script = Path(__file__).with_name("score.py")
            text = subprocess.run([sys.executable, "-X", "importtime", script, path], capture_output=True, text=True, check=True)
            self.assertNotIn("torch", text.stderr)
            self.assertIn("Chief's pick", text.stdout)
            for question in self.held:
                self.assertNotIn(question.asked["question"], text.stdout)
            told = json.loads(subprocess.run([sys.executable, script, path, "--json"], capture_output=True, text=True, check=True).stdout)
            self.assertEqual(told["held"], 40)


if __name__ == "__main__":
    unittest.main()

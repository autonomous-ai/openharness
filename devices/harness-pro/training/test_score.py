"""A score says what it knows, and says so when that is nothing yet."""

import json
import re
import subprocess
import sys
import tempfile
import unittest
from dataclasses import replace
from pathlib import Path

import made_up
from dataset import read, split
from score import ALONE, CHIEF, ENOUGH, MANY, READ, alone, beside, interval, luck, marks, right, said, table, unseen, without_a_model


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
        text = table(self.held, {CHIEF: [question.pick for question in self.held]}).split("which calls")[0]
        kinds = {line.rstrip(":"): said for line, said in zip(text.splitlines(), text.splitlines()[1:]) if line.endswith(":")}
        self.assertTrue(kinds)
        for kind, said_of_it in kinds.items():
            asked = sum(question.asked["kind"] == kind for question in self.held)
            self.assertEqual("not enough yet" in said_of_it, asked < ENOUGH, kind)

    def test_the_baselines(self):
        baselines = without_a_model(self.train, self.held)
        self.assertEqual(right(self.held, baselines["always the first"]), sum(question.call == 0 for question in self.held))
        self.assertEqual(right(self.held, baselines["Chief's pick"]), sum(question.pick == question.call for question in self.held))
        asked = [replace(question, asked={**question.asked, "proposed": proposed}) for question, proposed in zip(self.held, (1, -1, None))]
        self.assertEqual(without_a_model(self.train, asked)["what the agent proposes"], [1, 0, 0])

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

    def test_two_ways_are_told_apart_by_the_calls_only_one_had_right(self):
        """The exact sign test, against values worked out by hand: 2 x (1 + 15 + 105 + 455) / 2^15 for 12 to 3."""
        self.assertAlmostEqual(luck(12, 3), 0.0352, places=4)
        self.assertAlmostEqual(luck(3, 12), 0.0352, places=4)
        self.assertEqual((luck(0, 0), luck(5, 5)), (1, 1))
        self.assertAlmostEqual(luck(6, 0), 2 / 64)
        self.assertEqual(beside("11110001", "10001001"), "3 to 1, p 0.62")

    def test_the_marks_say_which_calls_were_right_and_no_words(self):
        calls = [question.call for question in self.held]
        self.assertEqual(marks(self.held, calls), "1" * len(self.held))
        self.assertEqual(marks(self.held, [None, *calls[1:]]), "0" + "1" * (len(self.held) - 1))
        text = re.sub(" +", " ", table(self.held, without_a_model(self.train, self.held)))
        self.assertIn(f"{CHIEF} {marks(self.held, [question.pick for question in self.held])}", text)

    def calls(self, *some, **other):
        """Calls that Chief may decide, with what a model said to each: (how many, how sure, how many of them right)."""
        held, answers = [], []
        for count, sure, theirs in some:
            for place in range(count):
                held.append(replace(self.held[0], call=1, final=False, asked={**self.held[0].asked, "options": ["Now", "Later"], "proposed": 1 if place < theirs else 0}, **other))
                answers.append((1 if place < theirs else 0, sure))
        return held, answers

    def test_chief_decides_alone_from_where_on_nine_in_ten_were_theirs(self):
        self.assertEqual(alone(*self.calls((60, 0.97, 58), (40, 0.8, 34), (30, 0.6, 15))), {"sure": 0.8, "share": 0.77, "right": 0.92})
        self.assertIsNone(alone(*self.calls((60, 0.97, 50), (40, 0.8, 34))))

    def test_of_few_calls_nothing_is_said(self):
        self.assertIsNone(alone(*self.calls((MANY - 1, 0.97, MANY - 1))))
        self.assertEqual(alone(*self.calls((MANY, 0.97, MANY)))["right"], 1)

    def test_those_as_sure_as_each_other_are_taken_together(self):
        """Ten right ones of sixty stand first only because they were sorted so."""
        self.assertIsNone(alone(*self.calls((60, 0.9, 60 * ALONE - 1))))

    def test_what_it_would_choose_against_its_agent_or_cannot_be_undone_is_never_taken(self):
        held, answers = self.calls((60, 0.97, 60))
        self.assertIsNone(alone([replace(one, final=True) for one in held], answers))
        self.assertIsNone(alone([replace(one, asked={**one.asked, "proposed": other}) for one, other in zip(held, [0, -1, None] * 20)], answers))

    def test_a_call_that_was_read_unsurely_does_not_judge_it(self):
        sure, unsure = self.calls((60, 0.97, 60)), self.calls((60, 0.97, 0), read=READ - 0.01)
        self.assertEqual(alone(sure[0] + unsure[0], sure[1] + unsure[1]), {"sure": 0.97, "share": 1.0, "right": 1.0})

    def test_a_call_that_was_made_after_they_heard_the_pick_does_not_judge_it(self):
        alone_, heard = self.calls((60, 0.8, 40)), self.calls((200, 0.97, 200), seen=True)
        self.assertIsNone(alone(alone_[0] + heard[0], alone_[1] + heard[1]))
        good = self.calls((60, 0.8, 58), (20, 0.3, 0))
        self.assertEqual(alone(good[0] + heard[0], good[1] + heard[1]), alone(*good))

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

"""A score says what it knows, and says so when that is nothing yet."""

import contextlib
import io
import json
import re
import subprocess
import sys
import tempfile
import unittest
from dataclasses import replace
from pathlib import Path
from unittest import mock

import made_up
import score
from dataset import moment, read, split
from score import CHIEF, ENOUGH, beside, interval, luck, marks, right, said, table, unseen, without_a_model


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

    def their_own(self, questions):
        return [replace(question, call=len(question.asked["options"])) for question in questions]

    def test_no_pick_has_a_call_in_their_own_way_right_and_it_has_its_digit(self):
        held = self.their_own(self.held[:2]) + self.held[2:]
        for name, answers in without_a_model(self.train, held).items():
            self.assertEqual(marks(held, answers)[:2], "00", name)
        self.assertEqual(marks(held, [question.call for question in self.held]), "00" + "1" * (len(held) - 2))

    def test_the_most_common_is_that_of_the_calls_with_an_option(self):
        def question(call, options):
            return replace(self.held[0], call=call, asked={**self.held[0].asked, "options": options})

        older = [question(2, ["Yes", "No"])] * 5 + [question(1, ["Now", "Later", "Never"])]
        self.assertEqual(without_a_model(older, [question(0, ["Now", "Later", "Never"])])["the most common"], [1])

    def test_the_table_for_people_is_of_the_calls_with_an_option(self):
        picks = {CHIEF: [question.pick for question in self.held], "trained": [question.call for question in self.held]}
        rest = {name: answers[10:] for name, answers in picks.items()}
        self.assertEqual(table(self.their_own(self.held[:10]) + self.held[10:], picks), table(self.held[10:], rest))

    def test_no_pick_is_a_wrong_pick(self):
        self.assertEqual(right(self.held, [None for _ in self.held]), 0)

    def test_each_is_asked_with_what_they_had_decided_before_it(self):
        """Held-out ones too, and nothing that came after: the adapter, its model before it learned, and recalling."""
        marked = [replace(question, words=f"canary {question.id}!") for question in (*self.train, *self.held)]
        asked, ways, held = [], [], {question.id for question in self.held}
        learned = mock.MagicMock()

        def answers(model, tokenizer, questions, zone, past):
            ways.append((questions, past))
            return [(0, 0.5) for _ in questions]

        fake = mock.Mock(load=lambda *_: (learned, None), answers=answers, likeliest=lambda model, tokenizer, some: asked.extend(some) or [0] * len(some))
        with mock.patch.dict(sys.modules, {"model": fake}), mock.patch.object(score, "read", lambda _: (marked, {})), \
                mock.patch.object(score, "seen", lambda _: {"base": "b", "to": self.train[-1].at.isoformat()}), \
                mock.patch.object(sys, "argv", ["score.py", "log", "--zone", "UTC", "--adapter", "new", "--before", "--recalled", "--json"]), contextlib.redirect_stdout(io.StringIO()):
            score.main()
        # model.py leaves out what each could not know (test_train.py).
        self.assertEqual([(len(questions), past) for questions, past in ways], [(len(self.held), marked)] * 2)
        beside_one = 0
        for question, (said, count) in zip(self.held, asked, strict=True):
            shown = {*re.findall(r"canary (\w+)!", said[1]["content"])}
            before = {one.id for one in marked if one.at < moment(question.asked["t"])}
            self.assertTrue(shown and shown <= before)
            self.assertEqual(count, len(question.asked["options"]))
            beside_one += bool(shown & held)
        self.assertGreater(beside_one, len(self.held) / 2)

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
            self.assertEqual((told["held"], {*told}), (40, {"held", "marks", "right"}))


if __name__ == "__main__":
    unittest.main()

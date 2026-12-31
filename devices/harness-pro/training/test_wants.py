"""A sentence that says "usually" is said only where it is so, and is held against words that what chose it never saw."""

import json
import unittest
from dataclasses import replace

import made_up
import wants
from dataset import split, understood

ABOUT = {"ship": "test", "delete": "backup copy", "design": "picture screen mockup", "spend": "month", "access": "week friday", "order": "first finished through"}


class Reader:
    """Stands in for the model, and reads as well as one can: it knows every way each thing is said."""

    def __init__(self):
        self.asked = []

    def kind(self, said):
        return next((kind for kind, ways in made_up.WANTS.items() if any(way in said for way in ways)), None)

    def write_each(self, asked):
        """As a careless one does: with nothing asked for, it says the choice again."""
        self.asked += asked
        said = [one[1]["content"].split('They said: "')[1].rstrip('"').split(", ", 1) for one in asked]
        return [want if want != "please" else option for option, want in said]

    def choose(self, asked, thoughts=3):
        self.asked += [one for one, _ in asked]
        return [self.did(one[1]["content"]) for one, _ in asked]

    def did(self, text):
        said, thing = text.split('They said: "')[1].split("\n\nDid they ask for this: ")
        is_so = self.kind(said) is not None and self.kind(said) == self.kind(thing)
        return int(is_so == thing.splitlines()[2].endswith("No"))


def person(seed=2, count=200):
    return split(understood("".join(json.dumps(record) + "\n" for record in made_up.decisions(count, seed)))[0])


class Wants(unittest.TestCase):
    def test_what_they_usually_ask_for_is_found_and_is_right_as_often_as_it_is_so(self):
        """The made-up person asks for something with half of the kinds, 7 times in 10: those are found, and no others."""
        right = said = 0
        for seed in range(1, 9):
            found, later, _, _ = wants.learn(Reader(), *person(seed))
            self.assertLessEqual(set(found), made_up.wants(seed))
            for kind, (thing, times, of) in found.items():
                self.assertIn(thing, made_up.WANTS[kind], "in their own words")
                self.assertGreaterEqual(times, of / 2)
            right, said = right + sum(map(sum, later.values())), said + sum(map(len, later.values()))
        self.assertGreater(said, 80)
        self.assertAlmostEqual(right / said, 0.7, delta=0.1)

    def test_what_they_did_in_a_way_of_their_own_took_nothing_to_ask_for_more_with(self):
        older, newest = person()
        own = [replace(one, call=len(one.asked["options"]), words="canary") for one in older[:20]]
        reader = Reader()
        self.assertEqual(wants.learn(reader, [*own, *older], [*own, *newest]), wants.learn(Reader(), older, newest))
        self.assertNotIn("canary", str(reader.asked))

    def test_what_is_usual_does_not_hang_on_what_they_then_said(self):
        older, newest = person()
        first, second = Reader(), Reader()
        found, later, *_ = wants.learn(first, older, newest)
        same, changed, *_ = wants.learn(second, older, [replace(one, words="canary, please") for one in newest])
        self.assertEqual(found, same)
        self.assertNotEqual(later, changed)
        self.assertEqual(sum(map(sum, changed.values())), 0)

    def test_half_of_the_times_and_four_of_them_is_usual_and_less_is_not(self):
        [ship, *_] = [one for one in person()[0] if one.asked["kind"] == "ship"]

        def of(asked, silent):
            calls = [replace(ship, words="ship, run the tests once more first")] * asked + [replace(ship, words="ship, please")] * silent
            return wants.usual(Reader(), calls).get("ship")

        self.assertEqual(of(4, 0), ("run the tests once more first", 4, 4))
        self.assertEqual(of(4, 4), ("run the tests once more first", 4, 8))
        self.assertIsNone(of(3, 0), "three times is no habit")
        self.assertIsNone(of(4, 5), "less than half is not usually")

    def test_a_choice_is_not_what_they_ask_for_with_it(self):
        """A model that says the choice again would be right about it often, and Chief would say nothing with it."""
        older, _ = person()
        things = wants.on_top(Reader(), older)
        self.assertGreater(sum(thing is None for thing in things), 60)
        for one, thing in zip(older, things):
            if thing:
                self.assertNotEqual(thing, one.asked["options"][one.call].lower())
        for thing, options, is_choice in (("hold it", ["Release it", "Hold it"], True), ("archive them", ["Archive them first"], True), ("run the tests first", ["Release it"], False), ("it", ["Yes"], True)):
            self.assertEqual(wants.repeats(thing, options), is_choice, thing)

    def test_the_ones_tried_are_like_the_others_and_not_like_each_other(self):
        things = ["use the blue one", "run the tests first", "test it again", None, "run a test again", "write down why", "tests before that"]
        tried = wants.likeliest(things)
        self.assertEqual(len(tried), wants.TRIED)
        self.assertIn("test", wants.stems(tried[0]))
        self.assertEqual(sum("test" in wants.stems(thing) for thing in tried), 1)

    def test_one_that_leans_to_a_letter_has_said_nothing(self):
        class Leans(Reader):
            def did(self, text):
                return 0

        older, newest = person()
        self.assertEqual(wants.learn(Leans(), older, newest)[:3], ({}, {}, []))


if __name__ == "__main__":
    unittest.main()

"""A sentence that says "usually" is said only where it is so, and is held against words that what chose it never saw."""

import json
import re
import unittest
from dataclasses import replace

import made_up
import wants
from dataset import split, understood

ZONE = "UTC"
SENTENCES = {
    "ship": "a test run first | You usually ask for a test run first.",
    "delete": "a backup kept | You usually want a backup kept for a while.",
    "design": "a picture first | You usually ask to see a picture first.",
    "spend": "one month only | You usually take it for one month only.",
    "access": "until the end of the week | You usually give it until the end of the week.",
    "order": "word when the first is done | You usually want word when the first is done.",
}


class Reader:
    """Stands in for the model, and reads as well as one can: it knows every way each thing is said."""

    def __init__(self):
        self.asked = []

    def write(self, asked):
        self.asked.append(asked)
        said = asked[1]["content"]
        return "\n".join(line for kind, line in SENTENCES.items() if sum(said.count(way) for way in made_up.WANTS[kind]) >= 3)

    def write_each(self, asked):
        """As a careless one does: with nothing asked for, it says the choice again."""
        self.asked += asked
        return [said.split("They said: ")[1].split(", ", 1)[1].strip('"') if not said.endswith('please"') else said.split('They said: "')[1].split(",")[0] for said in (one[1]["content"] for one in asked)]

    def choose(self, asked, thoughts=3):
        self.asked += [one for one, _ in asked]
        ways = {wants.READ: self.read, wants.SAME: self.same}
        return [ways.get(one[0]["content"], lambda _: 0)(one[1]["content"]) for one, _ in asked]

    def same(self, text):
        first, second = ({about for about in ("test", "backup", "picture", "month", "week", "word") if about in line} for line in text.splitlines()[:2])
        return int(bool(first & second) != text.splitlines()[3].endswith("The same"))

    def read(self, text):
        said, things = text.split("They said: ")[1].split("\n\n")
        for place, thing in enumerate(things.splitlines()):
            for kind, line in SENTENCES.items():
                if thing[3:] == line.split(" | ")[0] and any(way in said for way in made_up.WANTS[kind]):
                    return place
        return 0


def person(seed=2, count=200):
    return split(understood("".join(json.dumps(record) + "\n" for record in made_up.decisions(count, seed)))[0])


class Wants(unittest.TestCase):
    def test_what_they_always_ask_for_is_said_and_is_right(self):
        """The made-up person asks for something with half of the kinds, 7 times in 10: those are found, and no others."""
        right = times = theirs = 0
        for seed in range(1, 9):
            older, newest = person(seed)
            found, after, expected = wants.learn(Reader(), older, newest, ZONE)
            self.assertEqual({want for want, _ in found}, {SENTENCES[kind].split(" | ")[0] for kind in made_up.wants(seed)})
            one = wants.share(expected["where it was so of its kind"], after)
            times, right, theirs = times + one[0], right + one[1], theirs + one[2]
        self.assertAlmostEqual(right / times, 0.7, delta=0.08)
        self.assertGreater(right / theirs, 0.9)

    def test_what_is_expected_does_not_hang_on_what_they_then_said(self):
        older, newest = person()
        first, second = Reader(), Reader()
        _, after, expected = wants.learn(first, older, newest, ZONE)
        other = [replace(one, words="canary, tell me when the first one is done", call=0) for one in newest]
        _, changed, same = wants.learn(second, older, other, ZONE)
        self.assertNotEqual(after, changed)
        self.assertEqual(expected, same)
        # Only the reading of what they said sees it: neither what names the things nor what expects them.
        for asked in second.asked:
            if asked[0]["content"] != wants.READ:
                self.assertNotIn("canary", asked[1]["content"])

    def test_usually_is_said_only_where_it_is_so(self):
        older, newest = person()
        [ship, *_] = [one for one in older if one.asked["kind"] == "ship"]

        def expected(asked_for):
            return wants.by_kind([ship] * len(asked_for), asked_for, [ship])

        self.assertEqual(expected([0, 0, 0, 0]), [0])
        self.assertEqual(expected([0, 0, 0]), [None], "three times is no habit")
        self.assertEqual(expected([0] * 4 + [None] * 4), [0])
        self.assertEqual(expected([0] * 4 + [None] * 5), [None], "less than half of the times is not usually")
        self.assertEqual(expected([0] * 4 + [1] * 5), [1])
        [other, *_] = [one for one in older if one.asked["kind"] != "ship"]
        self.assertEqual(wants.by_kind([ship] * 8, [0] * 8, [other]), [None], "it is so of another kind alone")

    def test_a_choice_is_not_what_they_ask_for_with_it(self):
        """A model that names the choices would be right about them often, and Chief would say nothing with it."""
        class Names(Reader):
            def write(self, asked):
                return super().write(asked) + "\nhold it | You usually want to hold it.\nto archive them first | You usually want to archive them first."

        older, _ = person()
        found = [want for want, _ in wants.name(Names(), older)]
        self.assertEqual(set(found), {SENTENCES[kind].split(" | ")[0] for kind in made_up.wants(2)})
        given = wants.on_top(Reader(), older)
        self.assertFalse({"hold it", "release it", "archive them first", "ship", "yes"} & {thing.lower() for thing in given})
        self.assertGreater(len(given), 30)

    def test_one_habit_under_three_names_is_one(self):
        class Names(Reader):
            def write(self, asked):
                return "a test run first | You usually ask for a test run first.\nwait for tests first | You usually wait for tests first.\na backup kept | You usually want a backup kept.\ntest again first | You usually test again first."

        older, _ = person()
        self.assertEqual([want for want, _ in wants.name(Names(), older)], ["a test run first", "a backup kept"])

        class LeansToA(Names):
            def same(self, text):
                return 0

        self.assertEqual(len(wants.name(LeansToA(), older)), 4, "one that always says A has said nothing")

    def test_a_line_that_is_no_sentence_for_them_is_left_out(self):
        class Writes(Reader):
            def write(self, asked):
                return "Here they are:\n1. **a test first** | You usually ask for a test first.\n- two | They want two.\nthree\n" + "\n".join(f"{n}. thing {n}x | You usually want thing {n}x." for n in range(20))

        older, _ = person()
        found = wants.name(Writes(), older)
        self.assertEqual(found[0], ("a test first", "You usually ask for a test first."))
        self.assertEqual(len(found), wants.NAMED)
        self.assertTrue(all(re.match("You usually ", sentence) for _, sentence in found))

    def test_how_often_it_is_right_is_of_the_times_it_is_said(self):
        self.assertEqual(wants.share([0, 0, None, 1, None], [0, None, 0, 0, None]), (3, 1, 3))

    def test_with_nothing_asked_for_nothing_is_said(self):
        class Silent(Reader):
            def write(self, asked):
                return "none"

        self.assertEqual(wants.learn(Silent(), *person(), ZONE), ([], [], {}))


if __name__ == "__main__":
    unittest.main()

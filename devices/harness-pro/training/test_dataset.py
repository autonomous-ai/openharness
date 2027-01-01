"""Nothing about the answer may reach the prompt, and nothing held out may reach the training."""

import json
import random
import re
import tempfile
import time
import unittest
from collections import Counter
from dataclasses import replace
from datetime import datetime, timedelta, timezone
from pathlib import Path

import made_up
from dataset import ANSWERED, ASKED, LEFT_OUT, OWN_WAY, beside, is_own_way, messages, orders, read, split, told

ZONE = "Asia/Tokyo"
TYPES = Path(__file__).parents[3] / "cli/src/chief/types.ts"


def reading(records):
    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder, "decisions.jsonl")
        path.write_text("".join(json.dumps(record) + "\n" for record in records))
        return read(path)


def prompts(question):
    return [messages(question.asked, ZONE, order) for order in orders(question)]


def answered(id="d1", **fields):
    return {
        "id": id, "t": "2026-12-18T10:40:00Z", "kind": "ship", "agent": "a1", "machine": "m1", "message": 412,
        "question": "Open the beta tonight?", "options": ["Yes", "Keep it closed"], "facts": ["31 of 31 checks pass"],
        "spoken": "The beta is ready. Open it tonight?", "pick": 0, "why": "It is ready.", "by": "chief",
        "call": 1, "how": "said", "called": "2026-12-18T10:45:00Z", **fields,
    }


class NothingLeaks(unittest.TestCase):
    def test_every_field_of_a_decision_is_known_to_be_asked_or_not(self):
        """A field added to the type fails here until someone says which it is."""
        if not TYPES.exists():
            self.skipTest("the repository is not here")
        body = re.search(r"^export interface Decision \{\n(.*?)^\}", TYPES.read_text(), re.S | re.M).group(1)
        fields = set(re.findall(r"^  (\w+)\??:", body, re.M))
        self.assertEqual(fields - {*ASKED, *ANSWERED, *LEFT_OUT}, set())
        self.assertFalse({*ASKED} & {*ANSWERED, *LEFT_OUT})

    def test_the_prompt_is_the_same_whatever_the_person_answered(self):
        """Every field but the asked ones is changed, the call too: not a letter of any prompt may move."""
        other = {
            "call": 0, "afterView": True, "words": "canary words", "settles": "canary settles", "reason": "canary reason", "how": "typed", "called": "2026-12-19T01:00:00Z",
            "sent": [{"agent": "canary", "ok": False, "reason": "canary"}], "outcome": "canary outcome", "pick": 1,
            "why": "canary why", "by": "canary", "agent": "canary", "machine": "canary", "message": 7, "isAtKeyboard": True,
            "also": [{"agent": "canary", "message": 1}], "screen": "canary", "shows": "canary", "until": "2026-12-19T01:00:00Z", "imported": True, "isSet": True, "read": 0.97, "enough": True, "other": True, "final": True, "tried": True, "order": "canary", "on": "canary", "n": 7,
            "w": "2026-12-19T01:00:00Z", "saw": {"at": "canary", "text": "canary"}, "still": "canary", "yes": 1, "no": 0, "beside": 16,
            "isPlan": True, "isPrivate": True, "checkedNames": "canary", "alone": "canary alone", "warning": {"against": "canary instruction", "did": "canary report"},
            "topic": "canary topic", "tone": "concerned", "because": "canary because", "about": "canary about", "brought": "canary", "sure": 0.9, "recalled": 1, "due": "2026-12-19T02:00:00Z", "comes": {"option": 0, "said": "canary"}, "a field of tomorrow": "canary",
        }
        self.assertEqual({*other} - {"a field of tomorrow"}, {*ANSWERED, *LEFT_OUT} - {"id"})
        [one], _ = reading([answered()])
        [two], _ = reading([answered(**{**other, "afterView": False})])
        self.assertNotEqual(one.call, two.call)
        self.assertEqual(prompts(one), prompts(two))
        self.assertNotIn("canary", json.dumps(prompts(two)))

    def test_what_they_settled_is_read_and_stands_in_no_question(self):
        [one], _ = reading([answered(settles="  They keep\n it closed. ")])
        [none], _ = reading([answered()])
        self.assertEqual((one.settles, none.settles), ("They keep it closed.", ""))
        self.assertEqual(prompts(one), prompts(none))
        self.assertNotIn("They keep it closed.", beside(replace(one, id="another", at=one.at + timedelta(hours=1)), [one], ZONE))

    def test_what_the_agent_proposes_is_the_first_fact(self):
        def facts(**fields):
            [one], _ = reading([answered(**fields)])
            return [line for line in prompts(one)[0][1]["content"].splitlines() if line.startswith("- ")]

        self.assertEqual(facts(proposed=1), ["- The agent itself proposes: Keep it closed", "- 31 of 31 checks pass"])
        self.assertEqual(facts(proposed=-1, facts=[]), ["- The agent itself proposes none of them"])
        self.assertEqual(facts(), ["- 31 of 31 checks pass"])

    def test_words_changed_once_the_answer_was_known_are_not_shown(self):
        waiting = {field: value for field, value in answered().items() if field not in ANSWERED}
        after = answered(question="Open the beta tonight? They said no.", facts=["The person keeps it closed"], spoken="It stays closed.")
        [question], _ = reading([waiting, answered(), after])
        self.assertEqual(question.asked["question"], "Open the beta tonight?")
        self.assertNotIn("closed.", json.dumps(prompts(question)))
        self.assertEqual(question.call, 1)

    def test_the_persons_option_stands_once_in_each_place(self):
        for call in range(3):
            [question], _ = reading([answered(options=["Now", "Later", "Never"], call=call)])
            self.assertEqual(sorted(order.index(call) for order in orders(question)), [0, 1, 2, 3])
            self.assertEqual(orders(question)[0], (0, 1, 2, 3))

    def test_a_way_of_their_own_is_the_last_option_and_turns_with_the_others(self):
        [question], _ = reading([answered(options=["Now", "Later"], call=None, words="ask me in spring")])
        self.assertEqual([prompt[1]["content"].split("Options:\n")[1].splitlines() for prompt in prompts(question)], [
            ["A. Now", "B. Later", f"C. {OWN_WAY}"], ["A. Later", f"B. {OWN_WAY}", "C. Now"], [f"A. {OWN_WAY}", "B. Now", "C. Later"],
        ])
        self.assertEqual(messages(question.asked, ZONE), prompts(question)[0])
        self.assertEqual((OWN_WAY, question.asked["options"]), ("None of these: something of their own", ["Now", "Later"]))

    def test_nothing_can_be_learned_where_there_is_nothing_to_learn(self):
        """The person flips a coin and says so in every field written after: a reader that learns which words go with
        which answer must do no better than the coin. With any of those fields in the prompt it is right every time."""

        def right(shown):
            dice = random.Random(5)
            records = []
            for number, record in enumerate(made_up.decisions(1200, seed=5)):
                if "call" in record:
                    call = dice.randrange(2)
                    said = ["yes", "no"][call]
                    record |= {"options": ["Yes", "No"], "call": call, "words": f"{said} thanks", "reason": f"I say {said}",
                               "outcome": f"it was a {said}", "how": ["said", "typed"][call]}
                    records.append(record)
            train, held = split(reading(records)[0])
            by_id = {record["id"]: record for record in records}
            seen = [Counter(), Counter()]
            for question in train:
                seen[question.call].update(set(shown(question, by_id).split()))

            def guess(question):
                return max((0, 1), key=lambda call: sum((seen[call][word] + 1) / (seen[1 - call][word] + 1) for word in set(shown(question, by_id).split())))

            return sum(guess(question) == question.call for question in held) / len(held)

        self.assertLess(abs(right(lambda question, _: messages(question.asked, ZONE)[1]["content"]) - 0.5), 0.12)
        for field in ("words", "reason", "outcome", "how"):
            self.assertGreater(right(lambda question, by_id: messages(question.asked, ZONE)[1]["content"] + f" {field}={by_id[question.id][field]}"), 0.9, field)


class WhatIsRead(unittest.TestCase):
    def test_a_call_after_chiefs_pick_is_learned_from_and_judged_by_like_any_other(self):
        """In Advice nearly every call is one, and who chose otherwise all the same says most of all."""
        records = [answered(str(i), question=f"Question {i}?", called=f"2026-12-18T10:{40 + i:02d}:00Z") for i in range(1, 11)]
        records[0].update(afterView=True)
        records[-1].update(afterView=True, how="typed")
        questions, aside = reading(records)
        train, held = split(questions)
        self.assertEqual([question.id for question in train + held], [str(i) for i in range(1, 11)])
        self.assertEqual(([question.id for question in questions if question.seen], aside), (["1", "10"], {}))

    def test_that_they_had_chiefs_pick_is_known_by_any_line_and_is_in_no_prompt(self):
        given, copied = answered(afterView=True, w="2026-12-18T10:45:00Z"), answered(w="2026-12-18T10:46:00Z")
        [plain], _ = reading([copied])
        for lines in ([given, copied], [copied, given]):
            [question], _ = reading(lines)
            self.assertEqual((question.seen, prompts(question)), (True, prompts(plain)))
        self.assertFalse(plain.seen)

    def test_only_an_answer_that_is_an_option_counts(self):
        questions, aside = reading([
            answered("said"), answered("typed", how="typed"),
            answered("later", how="later", call=None), answered("later with a call", how="later"),
            answered("moved on", how="moved_on", call=None), answered("another answer", call=None),
            answered("out of range", call=2), answered("true is no option", call=True), answered("one option", options=["Yes"], call=0),
            {field: value for field, value in answered("waiting").items() if field not in ANSWERED},
        ])
        self.assertEqual({question.id for question in questions}, {"said", "typed"})
        self.assertEqual(aside, {"later": 2, "moved on": 1, "none of the options": 1, "not a decision": 3, "waiting": 1})

    def test_what_they_answered_in_a_way_of_their_own_is_a_call(self):
        for how in ("said", "typed"):
            [question], aside = reading([answered(call=None, how=how, words="open it to ten people", proposed=0)])
            self.assertEqual((question.call, is_own_way(question), question.words, aside), (2, True, "open it to ten people", {}))
            self.assertTrue(told(question).endswith(f' They took: {OWN_WAY}. "open it to ten people"'), told(question))
        [question], _ = reading([answered()])
        self.assertFalse(is_own_way(question))
        self.assertIn(" They took: Keep it closed.", told(question))

    def test_with_no_words_or_where_nobody_said_which_option_it_was_it_stays_aside(self):
        nobody = {field: value for field, value in answered("nobody", how="typed", words="open it").items() if field != "call"}
        questions, aside = reading([answered("no words", call=None), answered("blank", call=None, words=" "), answered("a reason alone", call=None, reason="It is late"), nobody])
        self.assertEqual((questions, aside), ([], {"none of the options": 4}))

    def test_what_is_no_answer_is_none_in_a_way_of_their_own_either(self):
        own = {"call": None, "words": "open it to ten people"}
        questions, aside = reading([answered("a", **own, kind="idea"), answered("b", **{**own, "how": "later"}), answered("c", **{**own, "how": "moved_on"}), answered("d", **{**own, "how": "auto"})])
        self.assertEqual((questions, aside), ([], {"an idea of Chief's": 1, "later": 1, "moved on": 1, "decided for them": 1}))

    def test_a_question_has_two_options_to_twenty_five_as_ours_is_one_more(self):
        for count, there in ((1, 0), (2, 1), (25, 1), (26, 0)):
            for call in (0, None):
                questions, aside = reading([answered(options=[f"Colour {place}" for place in range(count)], call=call, words="another one")])
                self.assertEqual((len(questions), aside), (there, {} if there else {"not a decision": 1}))

    def test_an_idea_of_chiefs_own_is_no_call_of_theirs(self):
        questions, aside = reading([answered("d1"), answered("d2", kind="idea", order="Make it faster.", options=["Yes, do it", "No, leave it"], call=0)])
        self.assertEqual([question.id for question in questions], ["d1"])
        self.assertEqual(aside["an idea of Chief's"], 1)

    def test_the_last_line_of_an_id_is_how_it_stands(self):
        questions, _ = reading([answered(call=0), answered(call=1)])
        self.assertEqual([question.call for question in questions], [1])

    def test_of_the_lines_of_several_computers_what_was_said_to_chief_stands(self):
        """The other computer had not heard, and wrote later that the agent went on without them."""
        said = answered(w="2026-12-18T10:45:00Z", on="aaaaaaaa")
        other = answered(call=None, how="moved_on", called=None, w="2026-12-18T10:47:00Z", on="bbbbbbbb")
        for lines in ([said, other], [other, said]):
            questions, aside = reading(lines)
            self.assertEqual(([question.call for question in questions], aside), ([1], {}))

    def test_with_nothing_said_the_newest_line_stands_wherever_it_is_in_the_file(self):
        old = answered(call=0, how="typed", w="2026-12-18T10:45:00Z")
        new = answered(call=1, how="typed", w="2026-12-18T10:50:00Z")
        for lines in ([old, new], [new, old]):
            self.assertEqual([question.call for question in reading(lines)[0]], [1])

    def test_a_line_of_another_computer_from_after_the_answer_is_not_shown(self):
        """It is first in the file, does not have the answer, and was worded once that was known."""
        waiting = {field: value for field, value in answered().items() if field not in ANSWERED}
        after = {**waiting, "question": "They keep it closed: tell the others?", "pick": 1, "w": "2026-12-18T11:00:00Z"}
        [question], _ = reading([after, {**waiting, "w": "2026-12-18T10:40:00Z"}, answered(w="2026-12-18T10:45:00Z")])
        self.assertEqual((question.asked["question"], question.pick), ("Open the beta tonight?", 0))

    def test_chiefs_pick_is_the_one_from_before_the_answer(self):
        waiting = {field: value for field, value in answered().items() if field not in ANSWERED}
        [question], _ = reading([waiting, answered(pick=1)])
        self.assertEqual(question.pick, 0)

    def test_what_recalling_picked_is_known_also_where_their_own_model_picked(self):
        for picked, recalled in (
            ({"pick": 1, "beside": 16}, 1),
            ({"pick": 0, "by": "own", "sure": 0.91, "recalled": 1}, 1),
            ({"pick": 0, "by": "own", "sure": 0.91}, None),
            ({"pick": 0}, None),
        ):
            [one], _ = reading([answered(call=None, how=None, called=None, w="2026-12-18T10:40:20Z", **picked), answered(w="2026-12-18T10:45:00Z")])
            self.assertEqual((one.pick, one.recalled), (picked["pick"], recalled))

    def test_what_chief_decided_for_them_teaches_nothing_and_what_they_made_of_it_does(self):
        waiting = {**{field: value for field, value in answered().items() if field not in ANSWERED}, "w": "2026-12-18T10:40:00Z", "t": "2026-12-18T10:40:00Z"}
        taken = {**waiting, "call": 1, "how": "auto", "called": "2026-12-18T10:40:00.300Z", "w": "2026-12-18T10:40:00.300Z"}
        questions, aside = reading([waiting, taken])
        self.assertEqual((questions, aside), ([], {"decided for them": 1}))
        for how in ("said", "typed"):
            [question], aside = reading([waiting, taken, {**taken, "call": 0, "how": how, "called": "2026-12-18T11:00:00Z", "w": "2026-12-18T11:00:00Z"}])
            self.assertEqual((question.call, aside), (0, {}))

    def test_put_off_and_answered_the_next_day_is_an_answer(self):
        waiting = {field: value for field, value in answered().items() if field not in ANSWERED}
        questions, aside = reading([waiting, {**waiting, "how": "later", "until": "2026-12-19T01:00:00Z"}, answered()])
        self.assertEqual(([question.call for question in questions], aside), ([1], {}))

    def test_one_answer_is_one_call_however_often_it_is_sent(self):
        """The store opens it anew for an agent that never got the answer, or that asked the same: its twin would be beside
        the question, with the answer on it."""
        def opened(id, t, **more):
            return {**{field: value for field, value in answered(id).items() if field not in ANSWERED}, "t": t, "w": t, **more}

        def said(id, t, at, **more):
            return answered(id, t=t, called=at, w=at, **more)

        first = [opened("d1", "2026-12-18T09:00:00Z"), said("d1", "2026-12-18T09:00:00Z", "2026-12-18T09:05:00Z")]
        sent_again = [opened("d2", "2026-12-18T10:00:00Z"), opened("d2", "2026-12-18T10:00:00Z", w="2026-12-18T10:00:00.004Z", call=1, words="as I said"), said("d2", "2026-12-18T10:00:00Z", "2026-12-18T10:01:00Z")]
        one_more_agent = [opened("d3", "2026-12-18T09:05:00.010Z"), said("d3", "2026-12-18T09:05:00.010Z", "2026-12-18T09:06:00Z")]
        another_day = [opened("d4", "2026-12-19T09:00:00Z"), said("d4", "2026-12-19T09:00:00Z", "2026-12-19T09:05:00Z")]
        another_question = [opened("d5", "2026-12-18T09:05:00.010Z", question="Is it round?"), said("d5", "2026-12-18T09:05:00.010Z", "2026-12-18T09:06:00Z", question="Is it round?")]
        before_chief = [answered("p1", t="2026-11-18T09:00:00Z", called="2026-11-18T09:00:00Z", w="2026-11-18T09:00:00Z", imported=True)]
        questions, aside = reading([*another_day, *sent_again, *one_more_agent, *another_question, *before_chief, *first])
        self.assertEqual([question.id for question in questions], ["p1", "d1", "d5", "d4"])
        self.assertEqual(aside, {"given to another one": 2})

    def test_a_great_many_to_one_question_are_read_in_no_time(self):
        """Each was held against each other: 8,000 took 19 seconds, and what one person could send some hours."""
        began, start = time.monotonic(), datetime(2026, 1, 1, tzinfo=timezone.utc)
        at = [(start + timedelta(minutes=3 * place)).isoformat() for place in range(40_000)]
        questions, aside = reading([answered(f"d{place}", t=when, called=(datetime.fromisoformat(when) + timedelta(minutes=1)).isoformat()) for place, when in enumerate(at)])
        self.assertEqual((len(questions), aside, questions[-1].id), (40_000, {}, "d39999"))
        self.assertLess(time.monotonic() - began, 60)

    def test_a_line_that_cannot_be_read_costs_that_line_alone(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder, "decisions.jsonl")
            path.write_text(json.dumps(answered()) + "\n" + json.dumps(answered("d2", called="soon")) + "\n" + json.dumps(answered("d3"))[:80])
            questions, aside = read(path)
        self.assertEqual((len(questions), aside), (1, {"not a decision": 2}))

    def test_the_day_is_the_persons_own(self):
        """18:30 on a Thursday in London is Friday morning in Ho Chi Minh City."""
        [question], _ = reading([answered(t="2026-12-17T18:30:00Z")])
        self.assertIn("When: Friday 03:30", messages(question.asked, ZONE)[1]["content"])
        self.assertIn("When: Thursday 18:30", messages(question.asked, "Europe/London")[1]["content"])

    def test_a_long_decision_stays_short(self):
        [question], _ = reading([answered(question="why " * 5000, facts=["because " * 900] * 400, spoken="so " * 9000)])
        self.assertLess(len(json.dumps(prompts(question)[0])), 6000)


class SomebodyWhoGoesTheirOwnWay(unittest.TestCase):
    """With one kind of thing they never take an option."""

    def test_it_is_with_one_kind_alone_and_always(self):
        for seed in (1, 2, 3):
            questions, aside = reading(made_up.decisions(300, seed, elsewhere=True))
            kinds = {question.asked["kind"] for question in questions if is_own_way(question)}
            self.assertEqual((len(kinds), aside), (1, {}))
            self.assertTrue(all(is_own_way(question) == (question.asked["kind"] in kinds) for question in questions))
            self.assertTrue(all(question.words for question in questions))

    def test_without_it_nobody_does_and_the_others_are_who_they_were(self):
        plain, own = list(made_up.decisions(120, 3)), list(made_up.decisions(120, 3, elsewhere=True))
        self.assertFalse([record for record in plain if record.get("call", 0) is None])
        self.assertEqual([one for one, other in zip(plain, own) if one != other], [one for one, other in zip(plain, own) if other.get("call", 0) is None])


class WhatIsHeldOut(unittest.TestCase):
    def days(self, count, **fields):
        return [answered(f"d{day:03}", t=f"2026-11-{day + 1:02}T03:00:00Z", called=f"2026-11-{day + 1:02}T04:00:00Z", **fields) for day in range(count)]

    def test_the_newest_fifth_is_held_out(self):
        records = self.days(25)
        random.Random(1).shuffle(records)
        train, held = split(reading(records)[0])
        self.assertEqual([question.id for question in held], ["d020", "d021", "d022", "d023", "d024"])
        self.assertEqual(len(train), 20)
        self.assertLess(max(question.at for question in train), min(question.at for question in held))

    def test_it_is_the_time_of_the_answer_that_counts(self):
        """Asked long ago and answered last: the newest the person has said."""
        records = self.days(10)
        records[0]["called"] = "2026-12-01T00:00:00Z"
        self.assertIn("d000", [question.id for question in split(reading(records)[0])[1]])

    def test_calls_from_before_chief_are_theirs_as_well(self):
        """Somebody new has no others: their model is trained on them, and judged by the newest."""
        train, held = split(reading(self.days(20, imported=True))[0])
        self.assertEqual((len(train), [question.id for question in held]), (16, ["d016", "d017", "d018", "d019"]))

    def test_what_was_decided_in_one_moment_is_on_one_side(self):
        """The log may hold a call twice, brought in as well: training on the one would show the answer to the other."""
        records = self.days(10)
        twice = [{**records[place], "id": f"{records[place]['id']} again", "imported": True} for place in (7, 8, 9)]
        train, held = split(reading(records + twice)[0])
        self.assertFalse({question.at for question in train} & {question.at for question in held})


if __name__ == "__main__":
    unittest.main()

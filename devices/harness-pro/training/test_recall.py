"""Past calls beside a question tell what the person chose then, and nothing of what they choose now."""

import contextlib
import io
import json
import os
import re
import sys
import tempfile
import threading
import unittest
from dataclasses import replace
from datetime import timedelta
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from unittest import mock

import ask
import made_up
import recall
from dataset import BEFORE, LAST, NOW, OWN_WAY, beside, known, messages, moment, moments, nearest, split, told, understood

ZONE = "Asia/Tokyo"


def person(count=200, seed=1):
    return understood("".join(json.dumps(record) + "\n" for record in made_up.decisions(count, seed)))[0]


class WhatIsShown(unittest.TestCase):
    def setUp(self):
        self.questions = person()
        self.older, self.held = split(self.questions)

    def text(self, question, past):
        return messages(question.asked, ZONE, before=beside(question, past, ZONE))[1]["content"]

    def test_the_question_never_shows_its_own_answer(self):
        """Its answer and all that was said with it are changed: with the same past beside it not a letter moves."""
        for question in self.held:
            other = replace(question, call=1 - question.call if question.call < 2 else 0, words="canary", pick=None)
            questions = [other if one is question else one for one in self.questions]
            self.assertEqual(self.text(question, self.questions), self.text(other, questions))
            self.assertNotIn("canary", self.text(other, questions))

    def test_what_was_answered_after_it_was_opened_is_not_shown(self):
        for question in self.questions[-60:]:
            opened, past = moment(question.asked["t"]), known(question, self.questions)
            self.assertTrue(all(one.at < opened for one in past))
            self.assertNotIn(question.id, [one.id for one in past])
        # Everything before is: nothing is lost by it.
        last = self.questions[-1]
        self.assertEqual(len(known(last, self.questions)), sum(one.at < moment(last.asked["t"]) for one in self.questions))

    def test_neither_list_has_one_that_was_answered_later(self):
        """The very same question, answered a minute before it was opened is in both, and in none a minute after, or at that moment."""
        for question in self.held:
            opened = moment(question.asked["t"])
            for minutes, times in ((-1, 2), (0, 0), (1, 0)):
                twin = replace(question, id="twin", words="canary", at=opened + timedelta(minutes=minutes))
                past = sorted([*self.questions, twin], key=lambda one: (one.at, one.id))
                self.assertEqual(self.text(question, past).count("canary"), times)

    def test_the_last_are_five_at_most_and_of_the_same_six_hours(self):
        question = self.held[0]
        opened = moment(question.asked["t"])
        older = [one for one in known(question, self.older) if one.at < opened - timedelta(hours=12)]

        def last(*hours):
            past = [*older, *(replace(older[0], id=f"n{n}", words=f"canary {n}", at=opened - timedelta(hours=hour)) for n, hour in enumerate(hours))]
            _, found, lines = beside(question, past, ZONE).removesuffix(NOW).partition(LAST)
            return [line.split('"')[1] for line in lines.splitlines()] if found else None

        self.assertEqual(last(5, 4, 3), ["canary 0", "canary 1", "canary 2"])
        self.assertEqual(last(5.9, 5, 4, 3, 2, 1, 0.5), [f"canary {n}" for n in range(2, 7)])
        self.assertEqual(last(6.01, 6, 1), ["canary 1", "canary 2"])
        # No heading where there is none.
        self.assertIsNone(last(6.01))

    def test_nothing_stands_before_it_where_there_is_no_past_call(self):
        question = self.held[0]
        self.assertEqual(beside(question, [], ZONE), "")
        self.assertEqual(beside(self.questions[0], self.questions, ZONE), "")
        self.assertTrue(self.text(question, []).startswith("Kind: "))
        self.assertEqual(self.text(question, self.older).split(NOW)[1], self.text(question, []))

    def test_a_past_call_is_a_line_with_what_was_proposed_and_what_they_took(self):
        one = replace(self.older[0], call=1, words="", asked={**self.older[0].asked, "question": "Paint the gate?", "options": ["Yes", "Leave it"], "proposed": None})
        line = lambda words="", call=1, **asked: told(replace(one, call=call, words=words, asked={**one.asked, **asked}))
        self.assertEqual(line(), "- Paint the gate? They took: Leave it.")
        self.assertEqual(line("not now", proposed=0), '- Paint the gate? Proposed: Yes. They took: Leave it. "not now"')
        self.assertEqual(line("fine", proposed=1), '- Paint the gate? Proposed: Leave it. They took: as proposed. "fine"')
        self.assertEqual(line("sell it", 2, proposed=1), f'- Paint the gate? Proposed: Leave it. They took: {OWN_WAY}. "sell it"')
        self.assertEqual(line(proposed=-1), "- Paint the gate? They took: Leave it.")
        # A letter less than each may have, and the sign that it was cut.
        long = line("w" * 200, 0, question="q" * 200, options=["a" * 100, "b" * 100], proposed=1)
        self.assertEqual(long, f'- {"q" * 159}… Proposed: {"b" * 79}…. They took: {"a" * 79}…. "{"w" * 119}…"')

    def test_it_picks_among_the_real_options_alone(self):
        """And what they answered in a way of their own is no miss of the pick's in the table."""
        own = understood("".join(json.dumps(record) + "\n" for record in made_up.decisions(200, 1, elsewhere=True)))[0]
        asked = []
        model = mock.Mock(choose=lambda some: [asked.append(one) or 0 for one in some])
        with contextlib.redirect_stderr(io.StringIO()):
            recall.recall([split(own)], ZONE, model, ["beside"])
        for (said, count), question in zip(asked, split(own)[1], strict=True):
            self.assertEqual(count, len(question.asked["options"]))
            self.assertIn(f"{'ABCD'[count]}. {OWN_WAY}", said[1]["content"].split(NOW)[1])

    def test_the_nearest_are_of_its_kind_and_share_its_rare_words(self):
        question = self.held[0]
        same = [one for one in self.older if one.asked["kind"] == question.asked["kind"]]
        twin, stranger = replace(same[0], id="twin", asked={**question.asked}), replace(same[0], id="stranger", asked={**question.asked, "kind": "other"})
        found = [one.id for one in nearest(question, [*self.older, twin, stranger], ZONE, count=len(same) + 2)]
        # The same words in another kind come after all of its own kind, and before those that share fewer.
        self.assertEqual((found[-1], found[0]), ("twin", "stranger"))
        self.assertEqual({*found[1:-1]}, {one.id for one in same})
        self.assertEqual(len(nearest(question, self.older, ZONE)), 12)
        # The least alike go first where there is no room for all.
        few = nearest(question, self.older, ZONE, letters=700)
        self.assertTrue(0 < len(few) < 12)
        self.assertEqual(few, nearest(question, self.older, ZONE)[-len(few):])

    def test_what_is_judged_is_never_beside_the_question(self):
        """At each earlier moment what is shown comes from the older part, and the newest fifth of all from nowhere."""
        asked = []
        model = mock.Mock(choose=lambda some: [asked.append(said[1]["content"]) or 0 for said, _ in some])
        marked = [replace(question, words=f"canary {question.id}!") for question in self.questions]
        with contextlib.redirect_stderr(io.StringIO()):
            held, picks = recall.recall(moments(marked), ZONE, model)
        newest = {question.id for question in self.held}
        self.assertFalse(newest & {question.id for question in held})
        self.assertEqual({*picks} & {*recall.WAYS.values()}, {"asked alone", "with their past calls beside it"})
        seen, asked = 0, iter(asked)
        for older, part in moments(marked):
            ids = {question.id for question in older}
            for way in recall.WAYS:
                for _ in part:
                    shown = {*re.findall(r"canary (\w+)!", next(asked))}
                    self.assertLessEqual(shown, ids if way == "beside" else set())
                    seen += len(shown)
        self.assertGreater(seen, 800)
        self.assertEqual({len(chosen) for chosen in picks.values()}, {len(held)})


# What both sides must say, word for word: made here, and read by cli/src/chief/decide/recall.spec.ts.
#   python test_recall.py write
SAME = Path(__file__).parents[3] / "cli/src/chief/decide/testing/recall.json"


def as_the_cli_says_it():
    lines = [record for record in made_up.decisions(46, seed=4) if "call" in record]
    # What the agent proposed: what they took, another option, none of them, and nobody looked.
    for number, line in enumerate(lines):
        line |= [{"proposed": line["call"]}, {"proposed": 1 - min(line["call"], 1)}, {"proposed": -1}, {}][number % 4]
    # What a real log has and the made-up one lacks: other letters, a call that is none, one from before Chief.
    lines[-3] |= {"question": "Mở bản thử cho mọi người tối nay?", "options": ["Mở", "Để sau"], "call": 1, "proposed": 0, "words": "chưa, đợi thứ hai 🙂", "facts": ["31 trên 31 kiểm tra đã qua"]}
    lines[11] |= {"how": "later", "call": None}
    # Ways of their own, by both ways to say it; and one with no words, and one of which nobody has said which option it was: these two are none.
    lines[12] |= {"how": "typed", "call": None, "words": "neither of them"}
    lines[30] |= {"how": "typed", "call": None, "words": "hỏi lại tôi vào thứ hai", "proposed": 0}
    lines[31] |= {"call": None, "words": ""}
    lines[32] = {name: value for name, value in lines[32].items() if name != "call"} | {"how": "typed"}
    # A kind of its own, each as long as one can be, so that not all twelve fit.
    for number, line in enumerate(lines[13:28]):
        line |= {"kind": "tidying", "question": f"Tidy shelf {number}? " + "It goes on and on. " * 12, "options": ["Throw it out " * 12, "Keep it there " * 12], "call": number % 2, "proposed": 1 - number % 2, "words": "yes  and\n more " * 60}
    lines[20] |= {"call": None, "words": "leave both, I draw one myself", "reason": "Neither is ours"}
    lines[13] = {name: value for name, value in lines[13].items() if name not in ("how", "called")} | {"imported": True}
    # What they decided in the hours before the newest question: at six hours it is one of the last, and a minute earlier it is none. All but the newest are
    # of its kind too, so they stand in both lists.
    opened = moment(lines[-1]["t"])
    for line, minutes in zip(lines[-5:-1], (361, 360, 200, 60)):
        at = opened - timedelta(minutes=minutes)
        line |= {"kind": lines[-1]["kind"] if minutes > 60 else "errand", "t": utc(at - timedelta(minutes=9)), "called": utc(at)}
    # What it is asked with, where somebody looked at what the agent proposes: an option, and none of them.
    lines[-1] |= {"proposed": 1}
    lines[-2] |= {"proposed": -1}
    questions, _ = understood("".join(json.dumps(line, ensure_ascii=False) + "\n" for line in lines))
    asked = []

    def ask(question, **like):
        before = beside(question, questions, ZONE)
        past, opened = known(question, questions), moment(question.asked["t"])
        # One in both lists is one.
        ids = {one.id for one in (*nearest(question, past, ZONE), *(one for one in past[-5:] if opened - one.at <= timedelta(hours=6)))}
        asked.append({"id": question.id, **like, "beside": len(ids), "messages": messages(question.asked, ZONE, before=before)})

    for question in questions[-3:]:
        ask(question)
    # One much like the long ones, and the first of all, which has no past.
    ask(replace(questions[-1], asked={**questions[-1].asked, **{name: lines[20][name] for name in ("kind", "question", "options", "facts")}}), like=lines[20]["id"])
    ask(questions[0])
    return json.dumps({"zone": ZONE, "decisions": lines, "asked": asked}, ensure_ascii=False, indent=1) + "\n"


def utc(at):
    return at.isoformat().replace("+00:00", "Z")


class TheSameInTheCli(unittest.TestCase):
    def test_both_say_it_word_for_word(self):
        if not SAME.parent.exists():
            self.skipTest("the repository is not here")
        self.assertEqual(SAME.read_text(encoding="utf-8"), as_the_cli_says_it(), "python test_recall.py write, and then run recall.spec.ts")

    def test_it_has_what_a_log_can_have(self):
        asked = json.loads(as_the_cli_says_it())["asked"]
        texts = [one["messages"][1]["content"] for one in asked]
        newest, long, first = texts[2], texts[3], texts[4]
        like, last = newest.split(NOW)[0].removeprefix(BEFORE).split(LAST)
        like, last = like.splitlines(), last.splitlines()
        self.assertEqual((len(like), len(last)), (12, 3))
        self.assertEqual([line in like for line in last], [True, True, False])
        self.assertEqual(asked[2]["beside"], len({*like, *last}))
        said = "\n".join(texts)
        for part in ("They took: as proposed.", f"They took: {OWN_WAY}.", "Proposed: ", "🙂"):
            self.assertIn(part, said)
        self.assertTrue([line for line in like if "Proposed" not in line])
        rows = long.split(NOW)[0].removeprefix(BEFORE).split(LAST)[0].splitlines()
        self.assertTrue(0 < len(rows) < 12)
        self.assertLessEqual(sum(len(row) + 1 for row in rows), 3_600)
        self.assertEqual((asked[4]["beside"], NOW in first), (0, False))


class TheRelay(unittest.TestCase):
    """A relay of the test's own, that answers as it is told."""

    def setUp(self):
        self.asked, self.answers = [], []
        test = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                test.asked.append((self.path, {name.lower(): value for name, value in self.headers.items()}, json.loads(self.rfile.read(int(self.headers["content-length"])))))
                status, text = test.answers.pop(0) if test.answers else (200, "B")
                body = json.dumps({"content": [{"type": "thinking", "thinking": "A?"}, {"type": "text", "text": text}]}).encode()
                self.send_response(status)
                self.send_header("content-length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *_):
                pass

        server = HTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.key = Path(folder.name, "pro-relay.key")
        self.write(url=f"http://127.0.0.1:{server.server_port}/", key="the-secret-key")
        for what, name, value in ((ask, "KEY", self.key), (ask.time, "sleep", mock.Mock())):
            patch = mock.patch.object(what, name, value)
            patch.start()
            self.addCleanup(patch.stop)

    def write(self, mode=0o600, **told):
        self.key.write_text(json.dumps(told))
        os.chmod(self.key, mode)

    def question(self):
        [question] = person(1)
        return messages(question.asked, ZONE), len(question.asked["options"])

    def test_it_is_asked_as_chief_asks_it(self):
        self.assertEqual(ask.Relay().choose([self.question()]), [1])
        self.assertEqual(len(self.asked), ask.THOUGHTS)
        path, headers, body = self.asked[0]
        self.assertEqual((path, headers["x-api-key"], body["model"]), ("/qwen/v1/messages", "the-secret-key", "qwen/qwen4-35b-a3b"))
        self.assertEqual(headers["user-agent"], "harness-chief", "the relay refuses Python's own name")
        self.assertEqual(body["thinking"], {"type": "enabled", "budget_tokens": ask.THINKING})
        self.assertGreater(body["max_tokens"], ask.THINKING)
        self.assertEqual([message["role"] for message in body["messages"]], ["user"])

    def test_what_most_of_the_thoughts_say_is_the_pick(self):
        for said, pick in ((["A", "B", "B"], 1), (["I cannot say", "A", "A"], 0), (["I cannot say"] * 3, None)):
            self.answers = [(200, text) for text in said]
            with mock.patch.object(ask, "AT_ONCE", 1):
                self.assertEqual(ask.Relay().choose([self.question()]), [pick])

    def test_a_busy_relay_is_asked_again_and_one_that_refuses_is_not(self):
        said, _ = self.question()
        self.answers = [(429, ""), (529, ""), (200, "B")]
        self.assertEqual(ask.Relay().write(said), "B")
        self.answers, before = [(401, "")], len(self.asked)
        with self.assertRaises(SystemExit) as stopped:
            ask.Relay().write(said)
        self.assertEqual((str(stopped.exception), len(self.asked)), ("Chief's model gave no answer: it answered 401", before + 1))

    def test_no_error_tells_the_key_or_the_address(self):
        self.write(url="http://127.0.0.1:1", key="the-secret-key")
        with self.assertRaises(SystemExit) as stopped:
            ask.Relay().write(self.question()[0])
        self.assertNotRegex(str(stopped.exception), "secret|127")
        for told, mode in (({"key": "k"}, 0o600), ({"key": "k", "url": "http://elsewhere"}, 0o600), ({"key": "k", "url": "https://it"}, 0o644)):
            self.write(mode, **told)
            with self.assertRaises(SystemExit) as stopped:
                ask.Relay()
            self.assertIn("chmod 600", str(stopped.exception))

    def test_a_letter_is_an_answer_and_a_word_is_not(self):
        for text, option in (("B", 1), (" **B**\n", 1), ("Answer: B", 1), ("They would choose option C.", 2), ("A person like this waits", None), ("D", None), ("", None), ("Yes", None)):
            self.assertEqual(ask.letter(text, 3), option, text)


if __name__ == "__main__":
    if sys.argv[1:] == ["write"]:
        SAME.write_text(as_the_cli_says_it(), encoding="utf-8")
    else:
        unittest.main()

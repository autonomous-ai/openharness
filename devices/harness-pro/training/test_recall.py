"""Past calls beside a question tell what the person chose then, and nothing of what they choose now."""

import contextlib
import io
import json
import os
import sys
import tempfile
import threading
import unittest
from dataclasses import replace
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from unittest import mock

import ask
import made_up
import recall
from dataset import NOW, OWN_WAY, known, messages, moment, moments, nearest, split, understood

ZONE = "Asia/Tokyo"


def person(count=200, seed=1):
    return understood("".join(json.dumps(record) + "\n" for record in made_up.decisions(count, seed)))[0]


class WhatIsShown(unittest.TestCase):
    def setUp(self):
        self.questions = person()
        self.older, self.held = split(self.questions)

    def text(self, question, past):
        return messages(question.asked, ZONE, past=past)[1]["content"]

    def test_the_question_never_shows_its_own_answer(self):
        """Its answer and all that was said with it are changed: with the same past beside it not a letter moves."""
        for question in self.held:
            other = replace(question, call=1 - question.call if question.call < 2 else 0, words="canary", pick=None)
            for show in (nearest, lambda one, past, zone: past):
                past, same = show(question, known(question, self.questions), ZONE), show(other, known(other, self.questions), ZONE)
                self.assertEqual(self.text(question, past), self.text(other, same))
                self.assertNotIn("canary", self.text(other, same))

    def test_what_was_answered_after_it_was_opened_is_not_shown(self):
        for question in self.questions[-60:]:
            opened, past = moment(question.asked["t"]), known(question, self.questions)
            self.assertTrue(all(one.at < opened for one in past))
            self.assertNotIn(question.id, [one.id for one in past])
        # Everything before is: nothing is lost by it.
        last = self.questions[-1]
        self.assertEqual(len(known(last, self.questions)), sum(one.at < moment(last.asked["t"]) for one in self.questions))

    def test_a_past_call_tells_what_they_chose_and_said(self):
        one = self.older[-1]
        before, now = self.text(self.held[0], [one]).split(NOW)
        self.assertIn(f"They chose: {one.asked['options'][one.call]}", before)
        self.assertIn(one.words, before)
        self.assertNotIn("They chose", now)
        self.assertEqual(now, self.text(self.held[0], []))

    def test_it_picks_among_the_real_options_alone(self):
        """And what they answered in a way of their own is no miss of the pick's in the table."""
        own = understood("".join(json.dumps(record) + "\n" for record in made_up.decisions(200, 1, elsewhere=True)))[0]
        asked = []
        model = mock.Mock(choose=lambda some: [asked.append(one) or 0 for one in some])
        with contextlib.redirect_stderr(io.StringIO()):
            recall.recall([split(own)], ZONE, model, ["nearest"])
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
        self.assertEqual(len(nearest(question, self.older, ZONE)), 16)

    def test_what_is_judged_is_never_beside_the_question(self):
        """At each earlier moment what is shown comes from the older part, and the newest fifth of all from nowhere."""
        shown = []

        def beside(way, question, older, zone):
            shown.append((question, past := real(way, question, older, zone)))
            return past

        real = recall.beside
        model = mock.Mock(choose=lambda asked: [0 for _ in asked])
        with contextlib.redirect_stderr(io.StringIO()), mock.patch.object(recall, "beside", beside):
            held, picks = recall.recall(moments(self.questions), ZONE, model)
        newest = {question.id for question in self.held}
        self.assertFalse(newest & {question.id for question in held})
        self.assertGreater(sum(len(past) for _, past in shown), 1000)
        for older, part in moments(self.questions):
            judged = {question.id for question in part}
            for question, past in shown:
                self.assertFalse(newest & {one.id for one in past})
                if question.id in judged:
                    self.assertFalse(judged & {one.id for one in past})
        self.assertEqual({len(chosen) for chosen in picks.values()}, {len(held)})


# What both sides must say, word for word: made here, and read by cli/src/chief/decide/recall.spec.ts.
#   python test_recall.py write
SAME = Path(__file__).parents[3] / "cli/src/chief/decide/testing/recall.json"


def as_the_cli_says_it():
    lines = [record for record in made_up.decisions(46, seed=4) if "call" in record]
    # What a real log has and the made-up one lacks: other letters, a long text, a call that is none, one from before Chief.
    lines[7] |= {"question": "Mở bản thử cho mọi người tối nay?", "options": ["Mở", "Để sau"], "call": 1, "words": "chưa, đợi thứ hai 🙂", "facts": ["31 trên 31 kiểm tra đã qua"]}
    lines[9] |= {"facts": [f"The {word} of it is long. " + "It goes on and on. " * 40 for word in ("first", "second", "third", "fourth", "fifth", "sixth")], "words": "yes  and\n more " * 60}
    lines[11] |= {"how": "later", "call": None}
    # Ways of their own, by both ways to say it; and one with no words, and one of which nobody has said which option it was: these two are none.
    lines[12] |= {"how": "typed", "call": None, "words": "neither of them"}
    lines[20] |= {"call": None, "words": "leave both, I draw one myself", "reason": "Neither is ours"}
    lines[30] |= {"how": "typed", "call": None, "words": "hỏi lại tôi vào thứ hai", "proposed": 0}
    lines[31] |= {"call": None, "words": ""}
    lines[32] = {name: value for name, value in lines[32].items() if name != "call"} | {"how": "typed"}
    # What the agent proposes, where somebody looked: an option, none of them, and nobody looked.
    lines[-1] |= {"proposed": 1}
    lines[-2] |= {"proposed": -1}
    lines[13] = {name: value for name, value in lines[13].items() if name not in ("how", "called")} | {"imported": True}
    log = "".join(json.dumps(line, ensure_ascii=False) + "\n" for line in lines)
    questions, _ = understood(log)
    asked = []
    for question in questions[-3:]:
        past = nearest(question, known(question, questions), ZONE)
        asked.append({"id": question.id, "beside": len(past), "messages": messages(question.asked, ZONE, past=past)})
    # One that is much like the long one, so that not all sixteen fit.
    long = replace(questions[-1], asked={**questions[-1].asked, **{name: lines[9][name] for name in ("kind", "question", "options", "facts")}})
    past = nearest(long, known(long, questions), ZONE, letters=4000)
    asked.append({"id": long.id, "like": lines[9]["id"], "letters": 4000, "beside": len(past), "messages": messages(long.asked, ZONE, past=past)})
    return json.dumps({"zone": ZONE, "decisions": lines, "asked": asked}, ensure_ascii=False, indent=1) + "\n"


class TheSameInTheCli(unittest.TestCase):
    def test_both_say_it_word_for_word(self):
        if not SAME.parent.exists():
            self.skipTest("the repository is not here")
        self.assertEqual(SAME.read_text(encoding="utf-8"), as_the_cli_says_it(), "python test_recall.py write, and then run recall.spec.ts")
        asked = json.loads(as_the_cli_says_it())["asked"]
        self.assertEqual([one["beside"] == 16 for one in asked], [True, True, True, False])
        self.assertTrue(any(f"They chose: {OWN_WAY}" in one["messages"][1]["content"] for one in asked))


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

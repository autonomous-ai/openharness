"""Who has a person's key is answered by that person's model, and by nobody else's, and what they send teaches that one alone."""

import contextlib
import io
import json
import secrets
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest import mock

import made_up
import serve
from score import RECALLED


def calls(count, **other):
    return [{**record, **other} for record in made_up.decisions(count) if "call" in record]


LAST = {"at": "2026-12-30T03:20:00Z", "calls": 3, "newest": "2026-12-29T21:00:00+00:00"}
ASKED = [{"role": "system", "content": "One letter."}, {"role": "user", "content": "Ship the violet kettle tonight?"}]


class Serving(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name).resolve()
        self.people = self.root / "people"
        self.people.mkdir()
        self.reads, self.nights, self.may_end = [], [], threading.Event()
        self.may_end.set()
        reader, people = serve.Reader(self.read), serve.People(self.people)
        reader.start()
        self.learner = serve.Learner(people, reader, self.night)
        self.learner.start()
        server = ThreadingHTTPServer(("127.0.0.1", 0), serve.handler(people, reader, self.learner))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        self.url = f"http://127.0.0.1:{server.server_port}"

    def night(self, folder, zone, lines):
        """What nightly.py leaves behind, without the card."""
        self.nights.append((folder.name, zone, len(lines.splitlines())))
        self.may_end.wait(10)
        if "break" in lines:
            raise OSError("no such card")
        used = "recalled" if "worse" in lines else "trained"
        name = f"adapter-{len(self.nights)}"
        (folder / name).mkdir()
        link = folder / "link"
        link.symlink_to(name)
        link.replace(folder / "adapter")
        line = {"at": "2026-12-30T03:20:00Z", "answered": len(lines.splitlines()), "newest": "2026-12-29T21:00:00+00:00", "held": 80, "right": {"trained": 66, RECALLED: 60}, "alone": {"sure": 0.66, "share": 0.44, "right": 0.91} if used == "trained" else None, "used": used}
        with open(folder / "runs.jsonl", "a") as runs:
            runs.write(json.dumps(line) + "\n")
        return f"{folder.name} is done"

    def read(self, adapter, asked):
        self.reads.append((adapter.parent.name, len(asked)))
        if "break" in asked[0][-1]["content"]:
            raise RuntimeError(asked[0][-1]["content"])
        # Kim's says B, everybody else's A.
        first = 1 if adapter.parent.name == "kim" else 0
        return [[-0.1 if place == first else -3.0 - place for place in range(26)] for _ in asked]

    def person(self, name, used="trained"):
        folder, key = self.people / name, secrets.token_urlsafe(32)
        (folder / "adapter-0").mkdir(parents=True)
        (folder / "adapter").symlink_to("adapter-0")
        (folder / "runs.jsonl").write_text(json.dumps({"used": used}) + "\n")
        (folder / "key").write_text(key + "\n")
        return key

    def ask(self, key, messages=ASKED, path="/v1/chat/completions"):
        return self.send("POST", path, key, {"model": "own", "messages": messages, "max_tokens": 1, "logprobs": True})

    def teach(self, key, sent=None, zone="Asia/Tokyo"):
        return self.send("PUT", "/v1/calls", key, {"zone": zone, "calls": calls(3) if sent is None else sent})

    def state(self, key):
        return self.send("GET", "/v1/state", key)[1]

    def learned(self, key):
        for _ in range(1000):
            if not (state := self.state(key))["learning"]:
                return state
            time.sleep(0.005)
        self.fail("it never ended")

    def send(self, method, path, key, body=None):
        request = urllib.request.Request(self.url + path, None if body is None else json.dumps(body).encode(), {"Authorization": f"Bearer {key}"}, method=method)
        try:
            with urllib.request.urlopen(request, timeout=10) as answer:
                return answer.status, json.load(answer)
        except urllib.error.HTTPError as refused:
            with refused:
                return refused.code, json.load(refused)

    def test_each_key_opens_one_model(self):
        kim, lee = self.person("kim"), self.person("lee")
        status, said = self.ask(kim)
        self.assertEqual((status, said["choices"][0]["message"]["content"]), (200, "B"))
        self.assertEqual(self.ask(lee)[1]["choices"][0]["message"]["content"], "A")
        self.assertEqual([name for name, _ in self.reads], ["kim", "lee"])
        top = said["choices"][0]["logprobs"]["content"][0]["top_logprobs"]
        self.assertEqual((top[0], len(top)), ({"token": "B", "logprob": -0.1}, 26))

    def test_no_key_and_a_wrong_one_open_none(self):
        kim = self.person("kim")
        for key in ("", "x", kim[:-1], kim + "x"):
            self.assertEqual(self.ask(key)[0], 401)
        self.assertEqual(self.reads, [])

    def test_who_is_better_off_with_recalling_has_no_model(self):
        self.assertEqual(self.ask(self.person("kim", used="recalled"))[0], 409)
        lee = secrets.token_urlsafe(32)
        self.teach(lee, calls(3, words="worse"))
        self.assertEqual(self.learned(lee), {"ready": False, "learning": False, **LAST, "right": 66, "of": 80, "recalled": 60, "alone": None})
        self.assertEqual(self.ask(lee)[0], 409)

    def test_who_sends_their_calls_for_the_first_time_is_known_from_then_on(self):
        """Nobody makes them a key or an account: the key is made of one they have (cli/src/chief/decide/trainer.ts)."""
        lee = secrets.token_urlsafe(32)
        self.assertEqual(self.state(lee), {"ready": False, "learning": False})
        self.assertEqual(self.ask(lee)[0], 401)
        self.assertEqual(self.teach(lee), (202, {"ready": False, "learning": True}))
        self.assertEqual(self.learned(lee), {"ready": True, "learning": False, **LAST, "right": 66, "of": 80, "recalled": 60, "alone": {"sure": 0.66, "share": 0.44, "right": 0.91}})
        status, said = self.ask(lee)
        self.assertEqual((status, said["alone"]), (200, 0.66))
        [folder] = self.people.iterdir()
        self.assertEqual(self.nights, [(folder.name, "Asia/Tokyo", 3)])
        self.assertNotIn(lee[:8], folder.name)
        for path in [folder, folder / "key"]:
            self.assertEqual(path.stat().st_mode & 0o077, 0)

    def test_nothing_they_sent_is_left_once_it_has_learned_or_failed(self):
        lee = secrets.token_urlsafe(32)
        with contextlib.redirect_stdout(io.StringIO()) as printed:
            for words in ("the violet kettle", "break the violet kettle"):
                self.assertEqual(self.teach(lee, calls(3, words=words))[0], 202)
                self.learned(lee)
                for path in self.root.rglob("*"):
                    if path.is_file():
                        self.assertNotIn("kettle", path.read_text())
        self.assertNotIn("kettle", printed.getvalue())
        self.assertIn("OSError", printed.getvalue())
        self.assertEqual(self.ask(lee)[0], 200)

    def test_what_comes_while_it_learns_is_learned_next_and_the_model_in_use_answers_meanwhile(self):
        kim = self.person("kim")
        self.may_end.clear()
        self.teach(kim)
        self.assertEqual((self.state(kim)["learning"], self.ask(kim)[0]), (True, 200))
        self.teach(kim, calls(5))
        self.assertTrue(self.state(kim)["learning"])
        self.may_end.set()
        self.assertEqual(self.learned(kim)["calls"], 5)
        self.assertEqual([count for *_, count in self.nights], [3, 5])

    def test_after_a_restart_it_learns_what_it_had_not(self):
        folder = self.people / "kim"
        self.person("kim")
        (folder / "sent.json").write_text(json.dumps({"zone": "Asia/Tokyo", "calls": calls(4)}))
        again = serve.Learner(serve.People(self.people), serve.Reader(self.read), self.night)
        again.reader.start()
        again.start()
        for _ in range(1000):
            if not (folder / "sent.json").exists():
                break
            time.sleep(0.005)
        self.assertEqual(self.nights, [("kim", "Asia/Tokyo", 4)])

    def test_a_night_that_failed_says_when_and_leaves_what_it_had_learned_from(self):
        kim = self.person("kim")
        with open(self.people / "kim" / "runs.jsonl", "a") as runs:
            for run in ({"at": "2026-12-28T03:00:00Z", "answered": 400, "newest": "n", "held": 160, "right": {"trained": 130, RECALLED: 120}, "used": "trained"}, {"at": "2026-12-29T03:00:00Z", "did": "nothing changed, out of time", "used": "trained"}):
                runs.write(json.dumps(run) + "\n")
        self.assertEqual(self.state(kim), {"ready": True, "learning": False, "at": "2026-12-29T03:00:00Z", "calls": 400, "newest": "n", "right": 130, "of": 160, "recalled": 120, "alone": None, "failed": True})

    def test_a_night_that_leaves_no_line_says_when_too(self):
        """Without one Chief sent all of it again as soon as it was over: nothing said that there had been a night."""
        lee = secrets.token_urlsafe(32)
        self.teach(lee, calls(3, question="break"))
        state = self.learned(lee)
        self.assertEqual((state["calls"], state["newest"], state["failed"], "at" in state), (0, None, True, True))

    def test_one_error_does_not_end_the_learning_of_all(self):
        lee, broken = secrets.token_urlsafe(32), self.person("broken")
        folder = next(one for one in self.people.iterdir() if one.name == "broken")
        # What is not to be moved: a folder stands where it goes.
        (folder / "now.json").mkdir()
        (folder / "now.json" / "in it").touch()
        (folder / "sent.json").write_text("{}")
        self.learner.due.set()
        time.sleep(0.1)
        self.teach(lee)
        self.assertTrue(self.learned(lee)["ready"])

    def test_an_adapter_that_could_not_be_read_in_is_read_in_later(self):
        class Card:
            """What peft does with names, and no more."""
            def __init__(self):
                self.peft_config, self.is_full = {}, False
            @classmethod
            def from_pretrained(cls, model, adapter, adapter_name):
                card = cls()
                card.peft_config[adapter_name] = adapter
                return card
            def eval(self):
                return self
            def delete_adapter(self, name):
                if name not in self.peft_config:
                    raise ValueError(f"Adapter {name} does not exist")
                del self.peft_config[name]
            def load_adapter(self, adapter, adapter_name):
                if adapter_name in self.peft_config:
                    raise ValueError("it is there already")
                if self.is_full == "at once":
                    raise MemoryError
                self.peft_config[adapter_name] = adapter
                if self.is_full:
                    raise MemoryError
            def set_adapter(self, name):
                self.used = self.peft_config[name]

        loaded = []
        model = mock.Mock(BASE="b", load=lambda base: (None, None), as_text=lambda *_: "", chances=lambda card, *_: loaded.append(card) or card.used)
        with mock.patch.dict("sys.modules", {"model": model, "peft": mock.Mock(PeftModel=Card)}):
            read = serve.on_the_card()
        adapters = [self.root / "lee" / f"adapter-{n}" for n in range(4)]
        for adapter in adapters:
            adapter.mkdir(parents=True)
            (adapter / "trained.json").write_text('{"base": "b"}')
        self.assertEqual(read(adapters[0], [ASKED]), adapters[0])
        for new, how in ((adapters[1], "at once"), (adapters[2], "in the middle")):
            loaded[0].is_full = how
            with self.assertRaises(MemoryError):
                read(new, [ASKED])
            loaded[0].is_full = False
            self.assertEqual(read(new, [ASKED]), new)

    def test_what_is_no_call_teaches_nothing(self):
        lee = secrets.token_urlsafe(32)
        for sent, zone in (([], "Asia/Tokyo"), (["a"], "Asia/Tokyo"), ("abc", "Asia/Tokyo"), (calls(3), "../../etc/passwd"), (calls(3), None)):
            self.assertEqual(self.teach(lee, sent, zone)[0], 400)
        self.assertEqual(self.teach("short")[0], 401)
        self.assertEqual((self.nights, list(self.people.iterdir())), ([], []))

    def test_there_is_room_for_so_many_people(self):
        with mock.patch.object(serve, "MOST_PEOPLE", 1):
            first = secrets.token_urlsafe(32)
            self.assertEqual(self.teach(first)[0], 202)
            self.assertEqual(self.teach(secrets.token_urlsafe(32))[0], 507)
            self.assertEqual(self.teach(first)[0], 202)
            self.learned(first)

    def test_at_a_start_those_in_use_are_read_in_and_no_others(self):
        self.person("kim")
        self.person("lee", used="recalled")
        (self.people / "max").mkdir()
        (self.people / "serve.log").touch()
        self.assertEqual([adapter.parent.name for adapter in serve.People(self.people).adapters()], ["kim"])

    def test_what_is_asked_together_is_read_together_and_never_for_two_people(self):
        keys = [self.person("kim"), self.person("lee")]
        with ThreadPoolExecutor(24) as pool:
            said = list(pool.map(lambda place: self.ask(keys[place % 2])[1]["choices"][0]["message"]["content"], range(24)))
        self.assertEqual(said, ["B", "A"] * 12)
        self.assertEqual({name: sum(count for one, count in self.reads if one == name) for name in ("kim", "lee")}, {"kim": 12, "lee": 12})
        self.assertLess(len(self.reads), 24)

    def test_what_fails_is_said_without_what_was_asked(self):
        kim, printed = self.person("kim"), io.StringIO()
        with contextlib.redirect_stdout(printed):
            status, said = self.ask(kim, [{"role": "user", "content": "break the violet kettle"}])
        self.assertEqual((status, said), (503, {"error": "not now"}))
        self.assertEqual(printed.getvalue(), "not answered: RuntimeError\n")
        self.assertEqual(self.ask(kim)[0], 200)

    def test_what_is_no_question_is_refused(self):
        kim = self.person("kim")
        self.assertEqual(self.ask(kim, path="/v1/more")[0], 404)
        self.assertEqual(self.ask(kim, messages=[{"role": "user"}])[0], 400)
        self.assertEqual(self.ask(kim, messages=[{"role": "user", "content": "x" * serve.MOST_BYTES}])[0], 404)


if __name__ == "__main__":
    unittest.main()

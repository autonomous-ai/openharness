"""Whose account asks is answered by that person's model, and by nobody else's, and what they send teaches that one alone. Nothing listens here: the server
asks Harness's for its work."""

import base64
import contextlib
import gzip
import io
import json
import os
import re
import secrets
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from datetime import datetime
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest import mock

import made_up
import nightly
import serve
from score import RECALLED


def calls(count, **other):
    return [{**record, **other} for record in made_up.decisions(count) if "call" in record]


def packed(body):
    return base64.b64encode(gzip.compress(json.dumps(body).encode())).decode()



class TheUnit(unittest.TestCase):
    def test_what_the_libraries_keep_goes_into_the_one_folder_it_may_write_in(self):
        """Triton keeps the kernels that it compiles in the home folder, and root's is read-only there: the first night of a new server failed."""
        script = (Path(__file__).parent / "service.sh").read_text()
        unit = re.search(r"<<UNIT\n.*?\nUNIT\n", script, re.DOTALL)[0]
        with tempfile.TemporaryDirectory() as folder:
            here = Path(folder).resolve()
            subprocess.run(["bash", "-euc", f"name=gpu-9\ncat > unit {unit}"], cwd=here, env={"PATH": os.environ["PATH"]}, check=True)
            lines = (here / "unit").read_text().splitlines()
        service = lines[lines.index("[Service]") : lines.index("[Install]")]
        self.assertIn(f"Environment=HOME={here}/home", service)
        self.assertIn(f"ReadWritePaths={here}", service)


KIM, LEE, MAX = "a" * 32, "b" * 32, "c" * 32
LAST = {"at": "2026-12-30T03:20:00Z", "calls": 3, "newest": "2026-12-29T21:00:00+00:00"}
ASKED = [{"role": "system", "content": "One letter."}, {"role": "user", "content": "Ship the violet kettle tonight?"}]


class Serving(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name).resolve()
        self.people = self.root / "people"
        self.people.mkdir()
        self.reads, self.nights, self.cards, self.may_end = [], [], [], threading.Event()
        self.may_end.set()
        reader, people = serve.Reader(self.read), serve.People(self.people)
        self.learner = serve.Learner(people, reader, self.night)
        # Once it has looked at who waits, and found nobody: slower than the test it took what that had only begun to put there.
        looks = threading.Event()
        with mock.patch.object(people, "sweep", lambda _: looks.set()):
            self.learner.start()
            looks.wait(10)
            with self.learner.due:
                pass
        self.desk = serve.Desk(people, reader, self.learner)

    def night(self, folder, zone, lines, card, knew=None):
        """What nightly.py leaves behind, without the card."""
        self.nights.append((folder.name, zone, len(lines.splitlines())))
        self.cards.append(card)
        self.may_end.wait(10)
        if "break" in lines:
            raise OSError("no such card")
        used = "recalled" if "worse" in lines else "trained"
        name = f"adapter-{len(self.nights)}"
        (folder / name).mkdir()
        if used == "trained":
            (folder / name / serve.JUDGED).mkdir()
        link = folder / "link"
        link.symlink_to(name)
        link.replace(folder / "adapter")
        line = {"at": "2026-12-30T03:20:00Z", "answered": len(lines.splitlines()), "newest": "2026-12-29T21:00:00+00:00", "held": 80, "right": {"trained": 66, RECALLED: 60}, "alone": {"sure": 0.66, "share": 0.44, "right": 0.91} if used == "trained" else None, "used": used, **({"knew": knew} if knew is not None else {})}
        with open(folder / "runs.jsonl", "a") as runs:
            runs.write(json.dumps(line) + "\n")
        return f"{folder.name} is done"

    def read(self, adapter, asked):
        # Of the one that was judged the folder is one deeper.
        person = next(name for name in map(lambda folder: folder.name, adapter.parents) if len(name) == 32 or name == "kim")
        self.reads.append((person + ("-judged" if adapter.name == serve.JUDGED else ""), len(asked)))
        if "break" in asked[0][-1]["content"]:
            raise RuntimeError(asked[0][-1]["content"])
        # Kim's says B, everybody else's A.
        first = 1 if person == KIM else 0
        # The one that was judged is less sure, by which it is told from the other.
        if adapter.name == serve.JUDGED:
            return [[-0.5 if place == first else -2.0 - place for place in range(26)] for _ in asked]
        return [[-0.1 if place == first else -3.0 - place for place in range(26)] for _ in asked]

    def person(self, person, used="trained", alone=None, judged=False):
        folder = self.people / person
        (folder / "adapter-0" / (serve.JUDGED if judged else "")).mkdir(parents=True)
        (folder / "adapter").symlink_to("adapter-0")
        (folder / "runs.jsonl").write_text(json.dumps({"used": used, **({"answered": 300} if used == "trained" else {}), **({"held": 80, "right": {"trained": 66, RECALLED: 60}, "alone": {"sure": alone}} if alone else {})}) + "\n")
        return folder

    def ask(self, person, what, body=None, id=None):
        return self.desk.take({"id": id or secrets.token_hex(8), "person": person, "what": what, **({} if body is None else {"body": packed(body)})})

    def pick(self, person, *asked):
        return self.ask(person, "pick", {"asked": list(asked) or [ASKED]})

    def teach(self, person, sent=None, zone="Asia/Tokyo"):
        return self.ask(person, "calls", {"zone": zone, "calls": calls(3) if sent is None else sent})

    def state(self, person):
        return self.ask(person, "state")[1]

    def learned(self, person):
        for _ in range(1000):
            if not (state := self.state(person))["learning"]:
                return state
            time.sleep(0.005)
        self.fail("it never ended")

    def until(self, is_so):
        for _ in range(1000):
            if is_so():
                return
            time.sleep(0.005)
        self.fail("never so")


class Asked(Serving):
    def test_each_person_is_answered_by_their_own_model(self):
        self.person(KIM), self.person(LEE)
        for person, letter in ((KIM, 1), (LEE, 0)):
            status, said = self.pick(person, ASKED, ASKED)
            self.assertEqual((status, len(said["letters"]), len(said["letters"][0])), (200, 2, 26))
            self.assertEqual([max(range(26), key=one.__getitem__) for one in said["letters"]], [letter, letter])
        self.assertEqual(self.reads, [(KIM, 2), (LEE, 2)])

    def test_it_says_back_how_many_their_chief_knew(self):
        """By that it learns again, and not by how many of them were of use here."""
        for knew, said in ((260, 260), (0, 0), (None, None), ("many", None), (True, None), (-1, None), (10**12, None)):
            with self.subTest(knew=knew):
                self.assertEqual(self.ask(LEE, "calls", {"zone": "Asia/Tokyo", "calls": calls(3), **({} if knew is None else {"knew": knew})})[0], 202)
                self.assertEqual(self.learned(LEE).get("knew"), said)

    def test_the_night_is_told_how_many_were_known(self):
        with mock.patch.object(serve.subprocess, "run", return_value=mock.Mock(stdout="done\n")) as run:
            serve.night(self.people / LEE, "Asia/Tokyo", "", None, 260, base="b")
            serve.night(self.people / LEE, "Asia/Tokyo", "", None)
        self.assertEqual([list(map(str, one.args[0][2:])) for one in run.call_args_list], [[str(self.people / LEE), "--zone", "Asia/Tokyo", "--knew", "260", "--base", "b"], [str(self.people / LEE), "--zone", "Asia/Tokyo"]])

    def test_many_years_of_calls_are_taken_and_a_question_as_long_is_not(self):
        self.person(KIM)
        many = [{**calls(1)[0], "id": f"d{place}", "facts": ["a" * 2_000]} for place in range(25_000)]
        self.assertEqual(self.teach(LEE, many)[0], 202)
        self.learned(LEE)
        self.assertEqual(self.nights[-1][2], 25_000)
        with mock.patch.object(serve, "asked_in", side_effect=lambda sent: self.assertIsNone(sent)):
            self.assertEqual(self.pick(KIM, [{"role": "user", "content": "a" * 11_000_000}])[0], 400)

    def test_nobody_is_who_has_none_and_what_is_no_person_or_no_request_is_nothing(self):
        self.person(KIM)
        self.assertEqual(self.pick(LEE)[0], 409)
        for person in ("", "..", f"../people/{KIM}", KIM[:-1], KIM.upper(), KIM + "\n"):
            self.assertEqual(self.pick(person)[0], 404)
            self.assertEqual(self.teach(person)[0], 404)
        for what in ("do", "people", "__class__", "take"):
            self.assertEqual(self.ask(KIM, what)[0], 404)
        self.assertEqual((self.reads, [folder.name for folder in self.people.iterdir()]), ([], [KIM]))

    def test_who_is_better_off_with_recalling_has_no_model(self):
        self.person(KIM, used="recalled")
        self.assertEqual(self.pick(KIM)[0], 409)
        self.teach(LEE, calls(3, words="worse"))
        self.assertEqual(self.learned(LEE), {"ready": False, "learning": False, **LAST, "right": 66, "of": 80, "recalled": 60, "alone": None})
        self.assertEqual(self.pick(LEE)[0], 409)

    def test_who_sends_their_calls_for_the_first_time_has_a_place_from_then_on(self):
        """Nobody makes them an account here: who it is Harness's server knows by their sign-in."""
        self.assertEqual(self.state(LEE), {"ready": False, "learning": False})
        self.assertEqual(list(self.people.iterdir()), [])
        self.may_end.clear()
        status, said = self.teach(LEE)
        self.assertEqual((status, said["ready"], said["learning"]), (202, False, True))
        self.may_end.set()
        self.assertEqual(self.learned(LEE), {"ready": True, "learning": False, **LAST, "right": 66, "of": 80, "recalled": 60, "alone": {"sure": 0.66, "share": 0.44, "right": 0.91}})
        status, said = self.pick(LEE)
        self.assertEqual((status, said["alone"]), (200, 0.66))
        self.assertEqual(self.nights, [(LEE, "Asia/Tokyo", 3)])
        self.assertEqual((self.people / LEE).stat().st_mode & 0o077, 0)

    def test_nothing_they_sent_is_left_once_it_has_learned_or_failed(self):
        with contextlib.redirect_stdout(io.StringIO()) as printed:
            for words in ("the violet kettle", "break the violet kettle"):
                self.assertEqual(self.teach(LEE, calls(3, words=words))[0], 202)
                self.learned(LEE)
                for path in self.root.rglob("*"):
                    if path.is_file():
                        self.assertNotIn("kettle", path.read_text())
        self.assertNotIn("kettle", printed.getvalue())
        self.assertIn("OSError", printed.getvalue())
        self.assertEqual(self.pick(LEE)[0], 200)

    def test_what_comes_while_it_learns_is_learned_next_and_the_model_in_use_answers_meanwhile(self):
        self.person(KIM)
        self.may_end.clear()
        self.teach(KIM)
        # Else what comes next takes its place before it has begun.
        self.until(lambda: self.nights)
        self.assertEqual((self.state(KIM)["learning"], self.pick(KIM)[0]), (True, 200))
        self.teach(KIM, calls(5))
        self.assertTrue(self.state(KIM)["learning"])
        self.may_end.set()
        self.assertEqual(self.learned(KIM)["calls"], 5)
        self.assertEqual([count for *_, count in self.nights], [3, 5])

    def test_after_a_restart_it_learns_what_it_had_not(self):
        folder = self.person(KIM)
        (folder / "sent.json").write_text(json.dumps({"zone": "Asia/Tokyo", "calls": calls(4)}))
        serve.Learner(serve.People(self.people), serve.Reader(self.read), self.night).start()
        self.until(lambda: self.nights)
        self.assertEqual(self.nights, [(KIM, "Asia/Tokyo", 4)])

    def test_a_night_that_failed_says_when_and_leaves_what_it_had_learned_from(self):
        folder = self.person(KIM)
        with open(folder / "runs.jsonl", "a") as runs:
            for run in ({"at": "2026-12-28T03:00:00Z", "answered": 400, "newest": "n", "held": 160, "right": {"trained": 130, RECALLED: 120}, "used": "trained"}, {"at": "2026-12-29T03:00:00Z", "did": "nothing changed, no room", "used": "trained"}):
                runs.write(json.dumps(run) + "\n")
        self.assertEqual(self.state(KIM), {"ready": True, "learning": False, "at": "2026-12-29T03:00:00Z", "calls": 400, "newest": "n", "right": 130, "of": 160, "recalled": 120, "alone": None, "failed": True})

    def test_a_night_that_leaves_no_line_says_when_too(self):
        """Without one Chief sent all of it again as soon as it was over: nothing said that there had been a night."""
        self.teach(LEE, calls(3, question="break"))
        state = self.learned(LEE)
        self.assertEqual((state["calls"], state["newest"], state["failed"], "at" in state), (0, None, True, True))

    def test_one_error_does_not_end_the_learning_of_all(self):
        folder = self.person(KIM)
        # What is not to be moved: a folder stands where it goes.
        (folder / "now.json").mkdir()
        (folder / "now.json" / "in it").touch()
        (folder / "sent.json").write_text("{}")
        tried = []
        with mock.patch.object(self.learner, "learn", side_effect=lambda one, card: (tried.append(one.name), serve.Learner.learn(self.learner, one, card))):
            self.teach(LEE)
            self.assertTrue(self.learned(LEE)["ready"])
            # Tried again with the next that anybody sends, and not without end.
            time.sleep(0.05)
        self.assertLessEqual(tried.count(KIM), 2)

    def test_each_card_learns_for_one_person_at_a_time_who_has_waited_longest_first(self):
        self.may_end.clear()
        for age, person in ((30, KIM), (10, LEE), (20, MAX)):
            folder = self.person(person)
            (folder / "sent.json").write_text(json.dumps({"zone": "Asia/Tokyo", "calls": calls(3)}))
            os.utime(folder / "sent.json", (time.time() - age, time.time() - age))
        self.desk.learner = serve.Learner(self.desk.people, self.desk.reader, self.night, ["1", "2"])
        self.desk.learner.start()
        for _ in range(1000):
            if len(self.nights) > 1:
                break
            time.sleep(0.005)
        time.sleep(0.05)
        self.assertEqual(({who for who, *_ in self.nights}, sorted(self.cards)), ({KIM, MAX}, ["1", "2"]))
        # What comes of who is learned from just now waits for that to end, though a card were free.
        self.teach(KIM, calls(5))
        self.may_end.set()
        self.assertEqual((self.learned(LEE)["calls"], self.learned(KIM)["calls"], self.learned(MAX)["calls"]), (3, 5, 3))
        self.assertEqual(sorted(count for _, _, count in self.nights), [3, 3, 3, 5])

    def test_who_has_learned_longest_ago_is_next_and_who_never_has_is_first(self):
        """Who sent theirs again and again had a card to themselves."""
        self.may_end.clear()
        for person, age, last in ((KIM, 30, "2026-12-30T03:00:00Z"), (LEE, 20, "2026-12-29T03:00:00Z"), (MAX, 10, None)):
            folder = self.person(person)
            (folder / "runs.jsonl").write_text(json.dumps({"at": last, "used": "trained"}) + "\n" if last else "")
            (folder / "sent.json").write_text(json.dumps({"zone": "Asia/Tokyo", "calls": calls(3)}))
            os.utime(folder / "sent.json", (time.time() - age,) * 2)
        self.may_end.set()
        self.desk.learner = serve.Learner(self.desk.people, self.desk.reader, self.night)
        self.desk.learner.start()
        for person in (KIM, LEE, MAX):
            self.learned(person)
        self.assertEqual([who for who, *_ in self.nights], [MAX, LEE, KIM])

    def on(self, count):
        """Until so many nights have begun."""
        for _ in range(1000):
            if len(self.nights) >= count:
                return
            time.sleep(0.005)
        self.fail("it never began")

    def test_who_has_everything_forgotten_is_not_first_again(self):
        """By that one account had the card for itself: it forgot and sent again, night after night."""
        self.teach(LEE), self.learned(LEE)
        self.may_end.clear()
        self.teach(MAX), self.on(2)
        self.ask(LEE, "forget")
        (self.person(KIM) / "runs.jsonl").write_text(json.dumps({"at": "2026-12-29T03:00:00Z", "used": "trained"}) + "\n")
        self.teach(LEE), self.teach(KIM)
        self.may_end.set()
        self.learned(LEE), self.learned(KIM)
        self.assertEqual([who for who, *_ in self.nights], [LEE, MAX, KIM, LEE])

    def test_what_comes_after_a_forgetting_is_learned_though_a_night_was_on(self):
        """It went with what that night had made, and their Chief had been told that it learns."""
        self.may_end.clear()
        self.teach(LEE), self.on(1)
        self.ask(LEE, "forget")
        self.assertEqual(self.teach(LEE, calls(5))[0], 202)
        self.may_end.set()
        state = self.learned(LEE)
        self.assertEqual((state["ready"], state["calls"], [count for *_, count in self.nights]), (True, 5, [3, 5]))
        self.assertEqual(len((self.people / LEE / "runs.jsonl").read_text().splitlines()), 1)

    def test_a_folder_that_is_damaged_is_nobody_elses_trouble(self):
        """Half a line, as a cut in the power leaves it. The server did not start with it, and what they sent stayed."""
        for person in (KIM, LEE):
            self.person(person)
        for damaged in ('{"at": "2026-12-29T03', "[1]\n", "\xff\n"):
            with open(self.people / KIM / "runs.jsonl", "a", encoding="latin-1") as runs:
                runs.write(damaged)
            self.assertEqual({adapter.parent.name for adapter in self.desk.people.adapters()}, {KIM, LEE})
            self.assertEqual((self.state(KIM)["ready"], self.pick(KIM)[0]), (True, 200))
        self.teach(KIM)
        self.assertEqual(self.learned(KIM)["calls"], 3)
        self.assertEqual([path.name for path in (self.people / KIM).glob("*.json")], [])

    def test_an_adapter_that_cannot_be_read_in_keeps_no_server_from_starting(self):
        for person in (KIM, LEE, MAX):
            self.person(person)

        def read(adapter, asked):
            if adapter.parent.name == LEE:
                raise ValueError("trained on another base")
            self.reads.append((adapter.parent.name, asked))

        with contextlib.redirect_stdout(io.StringIO()) as printed:
            serve.warm(self.desk.people, read)
        self.assertEqual(sorted(self.reads), [(KIM, [serve.FIRST]), (MAX, [serve.FIRST])])
        self.assertEqual(printed.getvalue(), f"{LEE}: not read in, ValueError\n")

    def left(self):
        return [path for path in self.root.rglob("*") if path.is_file() and "kettle" in path.read_text(errors="replace")]

    def test_what_a_night_left_that_was_killed_is_gone_as_it_ends(self):
        night = self.learner.night

        def killed(folder, zone, lines, card, knew):
            (folder / "work").mkdir()
            (folder / "work" / "decisions.jsonl").write_text(lines)
            return night(folder, zone, lines, card, knew)

        self.learner.night = killed
        self.teach(LEE, calls(3, words="the violet kettle"))
        self.learned(LEE)
        self.assertEqual((self.left(), self.pick(LEE)[0]), ([], 200))

    def test_at_a_start_nothing_is_there_that_a_cut_left(self):
        folder = self.person(KIM)
        for path in (folder / "work" / "decisions.jsonl", folder / "sent.1a2b.new", self.people / "gone-1" / "sent.json"):
            path.parent.mkdir(exist_ok=True)
            path.write_text("the violet kettle")
        self.desk.people.tidy()
        self.assertEqual((self.left(), [path.name for path in self.people.iterdir()], self.pick(KIM)[0]), ([], [KIM], 200))

    def test_a_night_that_was_cut_off_is_begun_again_once(self):
        """Where it is that night that brings the server down, it did so without end."""
        folder, told = self.person(KIM), json.dumps({"zone": "Asia/Tokyo", "calls": calls(4)})
        (folder / "now.json").write_text(told)
        # However often it starts while they only wait.
        for _ in range(3):
            self.desk.people.tidy()
            self.assertEqual(((folder / "now.json").exists(), (folder / "sent.json").read_text()), (False, told))
        (folder / "sent.json").replace(folder / "now.json")
        self.desk.people.tidy()
        self.assertEqual([path.name for path in folder.glob("*.json")], [])
        state = self.state(KIM)
        self.assertEqual((state["ready"], state["learning"], state["failed"], "at" in state), (True, False, True, True))
        # And the next that they send is learned as ever, also over one start.
        self.teach(KIM)
        self.assertEqual((self.learned(KIM)["calls"], (folder / "cut").exists()), (3, False))

    def test_what_they_sent_since_is_what_is_begun_again(self):
        folder = self.person(KIM)
        for name, count in (("now", 4), ("sent", 5)):
            (folder / f"{name}.json").write_text(json.dumps({"zone": "Asia/Tokyo", "calls": calls(count)}))
        self.desk.people.tidy()
        self.assertEqual((len(json.loads((folder / "sent.json").read_text())["calls"]), (folder / "now.json").exists()), (5, False))

    def test_a_folder_that_cannot_be_written_keeps_no_server_from_starting(self):
        for person in (KIM, LEE):
            folder = self.person(person)
            (folder / "cut").touch(), (folder / "now.json").write_text("{}"), (folder / "sent.1a2b.new").write_text("the violet kettle")
        full = lambda folder, run: (_ for _ in ()).throw(OSError("No space left")) if folder.name == KIM else nightly.add_run(folder, run)
        with mock.patch.object(serve, "add_run", full), contextlib.redirect_stdout(io.StringIO()) as printed:
            self.desk.people.tidy()
        self.assertEqual((self.left(), (self.people / LEE / "now.json").exists()), ([], False))
        self.assertEqual(printed.getvalue(), f"{KIM}: not tidied, OSError\n")

    def test_what_could_not_be_written_whole_is_not_left(self):
        (self.person(KIM) / "sent.json").mkdir()
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(self.teach(KIM, calls(3, words="the violet kettle"))[0], 503)
        self.assertEqual(self.left(), [])

    def test_who_was_forgotten_does_not_come_back_with_the_night_that_was_on(self):
        """What it writes to is made anew by what trains (peft makes the folder it saves to)."""
        night = self.learner.night
        self.learner.night = lambda folder, *rest: (self.may_end.wait(10), folder.mkdir(exist_ok=True), night(folder, *rest))[-1]
        self.may_end.clear()
        self.teach(LEE)
        for _ in range(1000):
            if self.learner.at_it:
                break
            time.sleep(0.005)
        self.assertEqual(self.ask(LEE, "forget")[0], 200)
        self.may_end.set()
        self.teach(KIM)
        self.assertTrue(self.learned(KIM)["ready"])
        self.assertEqual([path.name for path in self.people.iterdir()], [KIM])

    def test_who_is_gone_is_forgotten_though_nobody_sends_anything(self):
        seen = self.person(LEE) / "seen"
        seen.touch()
        os.utime(seen, (time.time() - 31 * 24 * 3600,) * 2)
        with mock.patch.object(serve, "LOOK", 0.01):
            self.person(KIM), self.teach(KIM), self.learned(KIM)
            for _ in range(1000):
                if not seen.parent.exists():
                    break
                time.sleep(0.005)
        self.assertEqual([path.name for path in self.people.iterdir()], [KIM])

    def test_who_sent_something_once_and_has_no_model_keeps_no_place_for_long(self):
        for person, used, days in ((KIM, "trained", 15), (LEE, "recalled", 15), (MAX, "recalled", 13)):
            folder = self.person(person, used)
            if used == "recalled":
                (folder / "adapter").unlink()
            (folder / "seen").touch()
            # Since then nothing came of them but the question how it stands, which their Chief has every night.
            os.utime(folder, (time.time() - days * 24 * 3600,) * 2)
            self.state(person)
        self.desk.people.sweep(time.time())
        self.assertEqual(sorted(path.name for path in self.people.iterdir()), [KIM, MAX])

    def test_a_night_that_begins_while_it_is_asked_is_one_that_goes_on(self):
        """What it learns from has another name then, and was found under neither."""
        folder, stat, asked = self.person(KIM), Path.stat, []
        (folder / "sent.json").write_text("{}")

        def begins(path, **how):
            asked.append(path.name)
            if len(asked) == 1:
                os.replace(folder / "sent.json", folder / "now.json")
                raise FileNotFoundError
            return stat(path, **how)

        with mock.patch.object(Path, "stat", begins):
            self.assertIsNotNone(serve.waits_since(folder))

    def test_it_says_since_when_what_it_learns_from_is_here(self):
        """By that their Chief knows whether it is from before they had it forget everything."""
        self.may_end.clear()
        self.teach(LEE)
        state = self.state(LEE)
        self.assertLess(abs(time.time() - datetime.fromisoformat(state["since"]).timestamp()), 60)
        self.may_end.set()
        self.assertNotIn("since", self.learned(LEE))

    def test_what_is_no_call_teaches_nothing(self):
        for sent, zone in (([], "Asia/Tokyo"), (["a"], "Asia/Tokyo"), ("abc", "Asia/Tokyo"), (calls(3), "../../etc/passwd"), (calls(3), None)):
            self.assertEqual(self.teach(LEE, sent, zone)[0], 400)
        for body in (None, "", "not packed", base64.b64encode(b"[]").decode(), packed([]), packed({"zone": "Asia/Tokyo", "calls": calls(3)})[:-40]):
            self.assertEqual(self.desk.take({"id": secrets.token_hex(8), "person": LEE, "what": "calls", **({} if body is None else {"body": body})})[0], 400)
        with mock.patch.dict(serve.MOST, {"calls": 500}):
            self.assertEqual(self.teach(LEE)[0], 400)
        self.assertEqual((self.nights, list(self.people.iterdir())), ([], []))

    def test_far_more_lines_than_anybody_has_are_refused_unread(self):
        """Three calls and then five million times 1 are 14 KB packed: every line of the server read them for half a minute."""
        with mock.patch.object(serve, "understood", side_effect=AssertionError("read")):
            self.assertEqual(self.teach(KIM, calls(3) + [1] * serve.MOST_LINES)[0], 400)

    def test_what_is_no_question_is_refused(self):
        self.person(KIM)
        for asked in ([], [[]], [[{"role": "user"}]], "abc", None, [ASKED] * 27):
            self.assertEqual(self.ask(KIM, "pick", {"asked": asked})[0], 400)
        self.assertEqual(self.reads, [])

    def test_a_question_far_longer_than_any_of_chiefs_is_refused(self):
        """It held the card, and with it everybody else's question: 26 orders of 380,000 letters are 15 KB packed."""
        self.person(KIM)
        long = [{"role": "user", "content": "a" * serve.IN_ONE}]
        for asked in ([[{"role": "user", "content": "a" * (serve.IN_ONE + 1)}]], [[{"role": "user", "content": "a"}] * 5], [long] * (serve.IN_ALL // serve.IN_ONE + 1)):
            self.assertEqual(self.pick(KIM, *asked)[0], 400)
        self.assertEqual(self.reads, [])
        self.assertEqual(self.pick(KIM, *[long] * (serve.IN_ALL // serve.IN_ONE))[0], 200)

    def test_one_person_has_one_question_at_a_time(self):
        """All four lines waited for the card with one person's, and nobody else was heard."""
        self.person(KIM), self.person(LEE)
        with ThreadPoolExecutor(3) as pool:
            with self.desk.reader.card:
                first, other = pool.submit(self.pick, KIM), pool.submit(self.pick, LEE)
                for _ in range(1000):
                    if self.desk.asking == {KIM, LEE}:
                        break
                    time.sleep(0.005)
                self.assertEqual(self.pick(KIM), (503, {"error": "one at a time"}))
            self.assertEqual((first.result()[0], other.result()[0]), (200, 200))
        self.assertEqual(self.pick(KIM)[0], 200)
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(self.pick(KIM, [{"role": "user", "content": "break"}])[0], 503)
        self.assertEqual(self.pick(KIM)[0], 200)

    def test_what_waited_too_long_for_the_card_is_read_for_nobody(self):
        self.person(KIM)
        with mock.patch.object(serve, "CARD_WAIT", 0.01), contextlib.redirect_stdout(io.StringIO()):
            with self.desk.reader.card:
                self.assertEqual(self.pick(KIM)[0], 503)
        self.assertEqual(self.reads, [])
        self.assertEqual(self.pick(KIM)[0], 200)

    def test_what_is_no_number_is_no_answer(self):
        """JSON has no such number: Harness's server refused the answer, and the line that had said it slept."""
        self.person(KIM)
        self.desk.reader.read = lambda adapter, asked: [[float("nan")] * 26 for _ in asked]
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(self.pick(KIM), (503, {"error": "not now"}))

    def test_the_one_that_was_judged_says_how_sure_beside_the_one_in_use(self):
        self.person(KIM, alone=0.7, judged=True), self.person(LEE, alone=0.6, judged=True)
        for person, first in ((KIM, 1), (LEE, 0)):
            self.reads.clear()
            status, said = self.pick(person, ASKED, ASKED)
            self.assertEqual((status, {*said}, said["alone"]), (200, {"letters", "judged", "alone"}, 0.7 if person == KIM else 0.6))
            self.assertEqual(([one[first] for one in said["letters"]], [one[first] for one in said["judged"]]), ([-0.1] * 2, [-0.5] * 2))
            self.assertEqual({len(one) for one in said["judged"]}, {26})
            self.assertEqual(self.reads, [(person, 2), (f"{person}-judged", 2)])

    def test_there_is_never_a_bar_without_the_model_it_was_found_with(self):
        """Nor is the one that was judged asked where there is no bar."""
        self.person(KIM, alone=0.7), self.person(LEE, judged=True)
        for person in (KIM, LEE):
            status, said = self.pick(person)
            self.assertEqual((status, {*said}, said["alone"]), (200, {"letters", "alone"}, None))
        self.assertEqual(self.reads, [(KIM, 1), (LEE, 1)])

    def test_what_is_no_number_of_the_one_that_was_judged_is_no_answer(self):
        self.person(KIM, alone=0.7, judged=True)
        read = self.desk.reader.read
        self.desk.reader.read = lambda adapter, asked: [[float("nan")] * 26 for _ in asked] if adapter.name == serve.JUDGED else read(adapter, asked)
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(self.pick(KIM), (503, {"error": "not now"}))

    def test_after_a_night_both_are_asked_once_before_chief_does(self):
        self.teach(KIM)
        self.learned(KIM)
        self.until(lambda: len(self.reads) == 2)
        self.assertEqual(self.reads, [(f"{KIM}-judged", 1), (KIM, 1)])

    def test_the_bar_is_of_the_night_that_made_the_model_that_answers(self):
        folder = self.person(KIM, judged=True)
        (folder / "runs.jsonl").write_text(json.dumps({"used": "trained", "held": 80, "right": {"trained": 66, RECALLED: 60}, "alone": {"sure": 0.7}}) + "\n")
        read = self.desk.reader.read

        def slowly(adapter, asked):
            if adapter.name != serve.JUDGED:
                with open(folder / "runs.jsonl", "a") as runs:
                    runs.write(json.dumps({"used": "trained", "held": 80, "right": {"trained": 66, RECALLED: 60}, "alone": {"sure": 0.5}}) + "\n")
            return read(adapter, asked)

        self.desk.reader.read = slowly
        self.assertEqual((self.pick(KIM)[1]["alone"], self.pick(KIM)[1]["alone"]), (0.7, 0.5))

    def test_many_orders_are_read_a_few_at_a_time(self):
        self.person(KIM)
        self.assertEqual(len(self.pick(KIM, *[ASKED] * 26)[1]["letters"]), 26)
        self.assertEqual([count for _, count in self.reads], [12, 12, 2])

    def test_the_card_reads_for_one_person_at_a_time(self):
        self.person(KIM), self.person(LEE)
        at_it, most = [], []
        read = self.desk.reader.read

        def slowly(adapter, asked):
            at_it.append(adapter)
            most.append(len(at_it))
            time.sleep(0.005)
            at_it.pop()
            return read(adapter, asked)

        self.desk.reader.read = slowly
        with ThreadPoolExecutor(2) as pool:
            said = list(pool.map(lambda person: [self.pick(person)[1]["letters"][0] for _ in range(8)], (KIM, LEE)))
        self.assertEqual([[one.index(max(one)) for one in theirs] for theirs in said], [[1] * 8, [0] * 8])
        self.assertEqual(max(most), 1)

    def test_there_is_room_for_so_many_people_and_as_the_disk_has_it(self):
        people, disk = self.desk.people, mock.Mock(free=serve.FREE + 3 * serve.EACH)
        with mock.patch.object(serve, "A_DAY", 2 * serve.A_NIGHT), mock.patch.object(serve.shutil, "disk_usage", lambda _: disk):
            self.assertEqual(people.room(), 2)
            self.assertEqual(self.teach(KIM)[0], 202)
            self.assertEqual(people.room(), 1)
            disk.free = serve.FREE + serve.EACH - 1
            self.assertEqual((people.room(), self.teach(LEE)[0], self.teach(KIM)[0]), (0, 507, 202))
            disk.free = 0
            self.assertEqual(people.room(), 0)
            disk.free = serve.FREE + 9 * serve.EACH
            self.assertEqual(serve.People(self.people, 3).room(), 5)
            self.learned(KIM)

    def test_there_is_room_for_as_many_as_a_card_has_time_for(self):
        """By how long their nights take, and not by heads: a hundred people of 28 minutes each are 47 hours a day."""
        def folders(minutes):
            for number, last in enumerate(minutes):
                folder = self.people / f"{number:032x}"
                folder.mkdir()
                (folder / "runs.jsonl").write_text("".join(json.dumps(run) + "\n" for run in last))
        room = lambda cards=1: serve.People(self.people, cards).room()
        disk = mock.Mock(free=10**15)
        with mock.patch.object(serve.shutil, "disk_usage", lambda _: disk):
            self.assertEqual((room(), room(2)), (40, 80))
            def of(*nights):
                shutil.rmtree(self.people), self.people.mkdir()
                folders(nights)
                return room(), room(2)

            took = lambda minutes: {"answered": 300, "minutes": minutes}
            self.assertEqual(of(*[[took(20.0), took(60.0)]] * 10), (20, 60))
            # One takes the place of four at most.
            self.assertEqual(of(*[[took(600.0)]] * 10), (0, 40))
            self.assertEqual(of([took(600.0)]), (36, 76))
            # A first night is short, and the later ones are not: 200 people of five minutes left room for more, and came to 93 hours a day.
            self.assertEqual(of(*[[took(5.0)]] * 40), (0, 40))
            # One that failed says nothing of how long theirs take: 400 of these left room on a server that was broken. Nor does one that had nothing to learn,
            # and was over in a moment, or a line that somebody damaged.
            self.assertEqual(of(*[[{"did": "nothing changed, train.py failed", "minutes": 1.5}]] * 40), (0, 40))
            self.assertEqual(of([took(90.0), {**took(0.0), "did": "nothing new"}, {"minutes": 1.5}], [took(0.1)], [took("long")], []), (34, 74))
            disk.free = serve.FREE + 5 * serve.EACH
            self.assertEqual(room(), 5)

    def test_the_room_is_reckoned_anew_with_each_night_and_each_who_comes_or_goes_and_no_folder_is_read_for_it(self):
        people, took = self.desk.people, [120.0]
        night = self.learner.night

        def long(folder, *others):
            said = night(folder, *others)
            lines = (folder / "runs.jsonl").read_text().splitlines()
            (folder / "runs.jsonl").write_text("\n".join([*lines[:-1], json.dumps({**json.loads(lines[-1]), "minutes": took[0]})]) + "\n")
            return said

        self.learner.night = long
        with mock.patch.object(serve.shutil, "disk_usage", lambda _: mock.Mock(free=10**15)):
            self.may_end.clear()
            self.assertEqual((self.teach(KIM)[0], people.room()), (202, 39))
            self.may_end.set()
            self.learned(KIM)
            self.until(lambda: people.room() == 36)
            took[0] = 60.0
            self.teach(KIM), self.learned(KIM)
            self.until(lambda: people.room() == 38)
            with mock.patch.object(serve, "runs_of", side_effect=AssertionError("read")), mock.patch.object(people, "folders", side_effect=AssertionError("read")):
                self.assertEqual(people.room(), 38)
            self.ask(KIM, "forget")
            self.assertEqual(people.room(), 40)
            for number in range(40):
                self.assertIsNotNone(people.welcome(f"{number:032x}"))
            self.assertEqual((people.room(), people.welcome(LEE)), (0, None))
            people.sweep(time.time() + serve.GONE_AFTER + 60)
            self.assertEqual(people.room(), 40)

    def test_who_is_gone_is_forgotten_with_all_that_was_here(self):
        self.person(KIM), self.person(LEE)
        self.assertEqual(self.ask(KIM, "forget"), (200, {"ready": False, "learning": False}))
        self.assertEqual([path.name for path in self.people.iterdir()], [LEE])
        self.assertEqual(self.state(KIM), {"ready": False, "learning": False})
        self.assertEqual(self.ask(MAX, "forget")[0], 200)

    def test_a_night_that_was_on_leaves_nothing_of_who_was_forgotten(self):
        self.may_end.clear()
        self.teach(LEE)
        for _ in range(1000):
            if self.nights:
                break
            time.sleep(0.005)
        self.ask(LEE, "forget")
        with contextlib.redirect_stdout(io.StringIO()):
            self.may_end.set()
            self.teach(KIM)
            self.assertTrue(self.learned(KIM)["ready"])
        self.assertEqual([path.name for path in self.people.iterdir()], [KIM])

    def test_who_was_not_heard_of_for_thirty_days_is_forgotten(self):
        for person, days in ((KIM, 29), (LEE, 31)):
            seen = self.person(person) / "seen"
            seen.touch()
            os.utime(seen, (time.time() - days * 24 * 3600,) * 2)
        os.utime(self.person(MAX), (time.time() - 31 * 24 * 3600,) * 2)
        serve.People(self.people).sweep(time.time())
        self.assertEqual([path.name for path in self.people.iterdir()], [KIM])
        self.state(KIM)
        serve.People(self.people).sweep(time.time() + 29 * 24 * 3600)
        self.assertEqual([path.name for path in self.people.iterdir()], [KIM])

    def test_who_has_no_model_yet_and_sends_nothing_keeps_no_place_and_who_was_learned_from_does(self):
        """For somebody recalling is better, and they decide little: they were removed, sent all of it again, and the same was learned for a whole night."""
        ago = time.time() - 15 * 24 * 3600
        for person, runs in ((KIM, [{"answered": 300, "used": "recalled"}, {"did": "nothing changed, stopped"}]), (LEE, [{"did": "nothing changed, stopped"}])):
            folder = self.people / person
            folder.mkdir()
            (folder / "runs.jsonl").write_text("".join(json.dumps(run) + "\n" for run in runs))
            (folder / "seen").touch()
            os.utime(folder, (ago,) * 2)
        serve.People(self.people).sweep(time.time())
        self.assertEqual([path.name for path in self.people.iterdir()], [KIM])

    def test_what_would_take_long_to_read_is_not_read(self):
        """21 million empty lists are 82 KB packed, and kept another person's pick waiting for four seconds."""
        pack = lambda text: base64.b64encode(gzip.compress(text, 1)).decode()
        for text in (b"[" + b"[]," * 21_000_000 + b"[]]", b"[" + b"{}," * 21_000_000 + b"{}]", b"[" + b"1," * 31_000_000 + b"1]"):
            body, began = pack(text), time.monotonic()
            self.assertTrue(serve.unpacked(body, serve.MOST["calls"]) is None)
            self.assertLess(time.monotonic() - began, 1)
        # As much as is taken of what somebody decided.
        some = json.dumps(calls(500))[1:-1].encode()
        text = b'{"zone":"UTC","calls":[' + b",".join([some] * (60_000_000 // len(some))) + b"]}"
        self.assertGreater(len(text), 55_000_000)
        self.assertGreater(len(serve.unpacked(pack(text), serve.MOST["calls"])["calls"]), 10_000)

    def test_at_a_start_those_in_use_are_read_in_and_no_others(self):
        now = time.time()
        for person, ago in ((KIM, 9), (LEE, 30)):
            seen = self.person(person) / "seen"
            seen.touch()
            os.utime(seen, (now - ago,) * 2)
        self.person(MAX, used="recalled")
        self.person("kim")
        (self.people / "serve.log").touch()
        self.assertEqual([adapter.parent.name for adapter in serve.People(self.people).adapters()], [LEE, KIM])
        (self.people / LEE / "adapter-0" / serve.JUDGED).mkdir()
        self.assertEqual([serve.name_of(adapter) for adapter in serve.People(self.people).adapters()], [f"{LEE}-judged", LEE, KIM])

    def test_what_fails_is_said_without_what_was_asked(self):
        self.person(KIM)
        with contextlib.redirect_stdout(io.StringIO()) as printed:
            answer = self.pick(KIM, [{"role": "user", "content": "break the violet kettle"}])
        self.assertEqual(answer, (503, {"error": "not now"}))
        self.assertEqual(printed.getvalue(), "pick: not answered, RuntimeError\n")
        self.assertEqual(self.pick(KIM)[0], 200)

    def test_what_is_told_again_is_done_once(self):
        self.person(KIM)
        first = self.ask(KIM, "pick", {"asked": [ASKED]}, id="1")
        self.assertEqual(self.ask(KIM, "pick", {"asked": [ASKED]}, id="1"), first)
        self.assertEqual(len(self.reads), 1)
        self.may_end.clear()
        in_it, read = threading.Event(), self.desk.reader.read
        self.desk.reader.read = lambda *asked: (in_it.set(), self.may_end.wait(10), read(*asked))[2]
        with ThreadPoolExecutor(1) as pool:
            one = pool.submit(self.ask, KIM, "pick", {"asked": [ASKED]}, "2")
            in_it.wait(10)
            self.assertIsNone(self.ask(KIM, "pick", {"asked": [ASKED]}, id="2"))
            self.may_end.set()
            self.assertEqual(one.result()[0], 200)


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


class OnTheCard(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root, self.loaded = Path(folder.name), []
        model = mock.Mock(BASE="b", load=lambda base: (None, None), as_text=lambda *_: "", chances=lambda card, *_: self.loaded.append(card) or card.used)
        with mock.patch.dict("sys.modules", {"model": model, "peft": mock.Mock(PeftModel=Card), "safetensors": mock.Mock(safe_open=self.opened)}):
            self.read = serve.on_the_card("b")

    @contextlib.contextmanager
    def opened(self, weights, _):
        if weights.read_text() != "whole":
            raise ValueError("header too large")
        yield

    def adapter(self, person, n=0, weights="whole", judged=False):
        adapter = self.root / person / f"adapter-{n}" / (serve.JUDGED if judged else "")
        adapter.mkdir(parents=True)
        (adapter / "trained.json").write_text('{"base": "b"}')
        (adapter / "adapter_model.safetensors").write_text(weights)
        return adapter

    def test_half_an_adapter_never_reaches_the_card(self):
        with self.assertRaises(ValueError):
            self.read(self.adapter("lee", weights=""), [ASKED])
        kim = self.adapter("kim")
        self.assertEqual((self.read(kim, [ASKED]), {*self.loaded[0].peft_config}), (kim, {"kim"}))

    def test_an_adapter_that_could_not_be_read_in_is_read_in_later(self):
        adapters = [self.adapter("lee", n) for n in range(4)]
        self.assertEqual(self.read(adapters[0], [ASKED]), adapters[0])
        for new, how in ((adapters[1], "at once"), (adapters[2], "in the middle")):
            self.loaded[0].is_full = how
            with self.assertRaises(MemoryError):
                self.read(new, [ASKED])
            self.loaded[0].is_full = False
            self.assertEqual(self.read(new, [ASKED]), new)

    def test_a_new_nights_two_take_the_place_of_the_old_two(self):
        lee = self.adapter("lee")
        self.read(lee, [ASKED])
        for n in range(3):
            for one in (self.adapter("kim", n), self.adapter("kim", n, judged=True)):
                self.assertEqual(self.read(one, [ASKED]), one)
            self.assertEqual(self.loaded[-1].peft_config, {"lee": lee, "kim": self.root / "kim" / f"adapter-{n}", "kim-judged": self.root / "kim" / f"adapter-{n}" / serve.JUDGED})

    def test_those_that_were_asked_for_last_stay_on_it(self):
        with mock.patch.object(serve, "ON_THE_CARD", 2):
            kim, lee, max_ = (self.adapter(person) for person in ("kim", "lee", "max"))
            for one in (kim, lee, kim, max_):
                self.assertEqual(self.read(one, [ASKED]), one)
            self.assertEqual({*self.loaded[0].peft_config}, {"kim", "max"})
            self.assertEqual(self.read(lee, [ASKED]), lee)


class Twice(unittest.TestCase):
    """serve.py started by hand beside the one that runs took the night that was on for one that was cut off, and removed what it wrote to (2026-12-31)."""

    # The whole of it but for the card. A night of theirs has a program of its own at work, which a kill -9 of serve.py leaves there.
    ALONE = """import subprocess, sys, types
sys.modules["model"] = types.SimpleNamespace(BASE="b")
import serve
def night(folder, *_, **__):
    (folder / "work").mkdir()
    (folder / "work" / "adapter").write_text("half of it")
    subprocess.run(["sleep", "20"])
serve.on_the_card, serve.night, serve.cards = lambda base: None, night, lambda: []
serve.main()
"""

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name).resolve()
        for script in Path(serve.__file__).parent.glob("*.py"):
            shutil.copy(script, self.root)
        (self.root / "alone.py").write_text(self.ALONE)
        self.kim = self.root / "servers" / "gpu-9" / "people" / KIM
        self.kim.mkdir(parents=True)
        (self.kim / "sent.json").write_text(json.dumps({"zone": "Asia/Tokyo", "calls": calls(3)}))
        (self.kim / "runs.jsonl").write_text(json.dumps({"at": "2026-12-30T03:20:00Z", "used": "recalled"}) + "\n")
        subprocess.run(["openssl", "ecparam", "-name", "prime256v1", "-genkey", "-noout", "-out", self.root / "servers" / "gpu-9" / "decide.key"], check=True, capture_output=True)

    def start(self):
        # In a group of its own, so that what a kill leaves of it goes with the test.
        one = subprocess.Popen([sys.executable, "-W", "ignore", "alone.py", "gpu-9", "--backend", "http://127.0.0.1:9"], cwd=self.root, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, start_new_session=True)

        def end():
            with contextlib.suppress(ProcessLookupError, PermissionError):
                os.killpg(one.pid, signal.SIGKILL)
            one.wait()
            one.stdout.close()
        self.addCleanup(end)
        return one

    def there(self):
        return {str(path.relative_to(self.root)): path.read_bytes() for path in sorted((self.root / "servers").rglob("*")) if path.is_file()}

    def test_a_second_one_ends_at_once_and_touches_nothing_and_after_a_kill_the_next_one_starts(self):
        first = self.start()
        self.assertEqual(first.stdout.readline(), "ready\n")
        for _ in range(1000):
            if (self.kim / "work" / "adapter").exists():
                break
            time.sleep(0.01)
        before = self.there()
        self.assertLessEqual({f"servers/gpu-9/people/{KIM}/{name}" for name in ("now.json", "work/adapter", "runs.jsonl")}, {*before})
        second = self.start()
        self.assertEqual((second.stdout.readline(), self.there()), ("gpu-9 runs already\n", before))
        self.assertEqual((second.stdout.read(), second.wait(10), first.poll()), ("", 1, None))
        os.kill(first.pid, signal.SIGKILL)
        first.wait()
        self.assertEqual(self.start().stdout.readline(), "ready\n")


class Cards(unittest.TestCase):
    """What nvidia-smi says there is, in MiB."""

    def starts(self, listed):
        """The whole of serve.py on a machine with these cards, as far as it comes without a model: what it says, and whether it looked for its key's folder."""
        with tempfile.TemporaryDirectory() as folder:
            for script in Path(serve.__file__).parent.glob("*.py"):
                shutil.copy(script, folder)
            smi = Path(folder, "nvidia-smi")
            smi.write_text(f"#!/bin/sh\nprintf '{listed}'\n")
            smi.chmod(0o755)
            done = subprocess.run([sys.executable, "-W", "ignore", Path(folder, "serve.py"), "gpu-9"], capture_output=True, text=True, env={**os.environ, "PATH": f"{folder}:{os.environ['PATH']}"}, timeout=60)
            return done.returncode, done.stdout + done.stderr

    def test_one_card_that_has_no_room_to_answer_and_learn_does_not_start_and_says_why(self):
        """The model would be there twice, and each night fail: no memory left."""
        for listed, size in (("0, 24564\\n", 24), ("0, 16376\\n", 16)):
            self.assertEqual(self.starts(listed), (1, f"one card of {size} GB cannot answer and learn: two of 24, or one of 48\n"))

    def test_one_large_card_does_both_and_of_more_the_first_answers(self):
        for listed, learning in (("0, 24564\n1, 24564\n", ["1"]), ("0, 24564\n1, 24564\n2, 24564\n", ["1", "2"]), ("0, 49140\n", ["0"]), ("0, 40960\n", ["0"]), ("0, [N/A]\n", ["0"]), ("", [None]), ("No devices were found\n", [None])):
            with mock.patch.object(serve.shutil, "which", lambda _: "nvidia-smi"), mock.patch.object(serve.subprocess, "run", lambda *_, **__: mock.Mock(stdout=listed)):
                self.assertEqual(serve.learning_on(serve.cards()), learning)


class Lines(Serving):
    """Against a server that has the two routes, and takes no request that is not signed with the key."""

    def setUp(self):
        super().setUp()
        self.key, self.known = self.root / "decide.key", self.root / "decide.pub"
        subprocess.run(["openssl", "ecparam", "-name", "prime256v1", "-genkey", "-noout", "-out", self.key], check=True, capture_output=True)
        subprocess.run(["openssl", "ec", "-in", self.key, "-pubout", "-out", self.known], check=True, capture_output=True)
        self.work, self.said, self.rooms, self.once, self.answer = [], [], [], set(), 200
        test, lock = self, threading.Lock()

        class Backend(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                with lock:
                    status = test.answer if test.signed(self.headers["x-harness-signed"], self.path) else 401
                    here = [test.work.pop(0)] if status == 200 and self.path == serve.WORK and test.work else []
                    if self.path == serve.WORK:
                        test.rooms.append(body["room"])
                    elif status == 200:
                        test.said.append((self.path.rsplit("/", 1)[1], body["status"], body["said"]))
                said = json.dumps({"success": True, "data": {"work": here}}).encode()
                self.send_response(status)
                self.send_header("Content-Length", str(len(said)))
                self.end_headers()
                self.wfile.write(said)
                # As a proxy does with a connection that was still for a while.
                self.close_connection = status == 200 and self.path != serve.WORK

            def log_message(self, *_):
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Backend)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)

    def signed(self, signed, path):
        name, at, once, signature = re.fullmatch(r"([a-z0-9-]{1,32})\.(\d{13})\.([\w-]{16,64})\.([A-Za-z0-9+/]{64,128}={0,2})", signed).groups()
        self.assertNotIn(once, self.once)
        self.once.add(once)
        self.assertLess(abs(time.time() * 1000 - int(at)), 60_000)
        with tempfile.NamedTemporaryFile() as file:
            file.write(base64.b64decode(signature))
            file.flush()
            return b"OK" in subprocess.run(["openssl", "dgst", "-sha256", "-verify", self.known, "-signature", file.name], input=f"chief-decide {name} {at} {once} {path}".encode(), capture_output=True).stdout

    def line(self, key=None):
        return serve.Line(self.desk, f"http://127.0.0.1:{self.server.server_port}", "gpu-9", serve.signer(key or self.key))

    def test_it_asks_for_its_work_and_says_what_came_of_it(self):
        self.person(KIM)
        self.work = [{"id": "1", "person": KIM, "what": "pick", "body": packed({"asked": [ASKED]})}, {"id": "2", "person": LEE, "what": "state"}]
        line = self.line()
        # The disk here has more or less room each moment, by whatever else is at work.
        with mock.patch.object(serve.shutil, "disk_usage", lambda _: mock.Mock(free=10**15)):
            for _ in range(3):
                line.turn()
        [(one, status, said), two] = self.said
        self.assertEqual((one, status, said["letters"][0][1]), ("1", 200, -0.1))
        self.assertEqual(two, ("2", 200, {"ready": False, "learning": False}))
        # Kim's folder was put there by this test, and is not counted.
        self.assertEqual(self.rooms, [40] * 3)

    def test_another_key_is_not_let_in(self):
        other = self.root / "other.key"
        subprocess.run(["openssl", "ecparam", "-name", "prime256v1", "-genkey", "-noout", "-out", other], check=True, capture_output=True)
        with self.assertRaises(serve.Refused):
            self.line(other).turn()

    def test_it_comes_back_by_itself_and_says_so_once(self):
        """Down for eight tries, there for two requests, down again, and there once more."""
        class Over(BaseException):
            pass

        line, slept, printed = self.line(), [], io.StringIO()
        self.answer = 503
        turn, turns = line.turn, []

        def one_turn():
            turns.append(len(slept))
            if turns.count(8) == 3:
                self.answer = 503
            turn()

        def sleep(seconds):
            slept.append(seconds)
            if len(slept) == 8:
                self.answer = 200
                self.work = [{"id": "1", "person": LEE, "what": "state"}]
            if len(slept) == 9:
                raise Over

        line.turn = one_turn
        with mock.patch.object(serve.time, "sleep", sleep), contextlib.redirect_stdout(printed), self.assertRaises(Over):
            line.run()
        self.assertEqual(slept, [1, 2, 4, 8, 16, 32, 60, 60, 1])
        self.assertEqual(self.said, [("1", 200, {"ready": False, "learning": False})])
        self.assertEqual(printed.getvalue().splitlines(), ["no line to Harness's server: HTTPException", "the line is there again", "no line to Harness's server: HTTPException"])


if __name__ == "__main__":
    unittest.main()

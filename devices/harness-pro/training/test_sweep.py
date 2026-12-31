"""The sweep uses each card for one run at a time, ends, shows what failed beside what did not, and leaves a person's
newest calls, and their words, out of it."""

import contextlib
import io
import json
import os
import signal
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest import mock

import made_up
import model
import nightly
import sweep
from dataset import read, split
from recall import WAYS
from score import CHIEF

ZONE = "Asia/Tokyo"


class Sweep(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.folder = self.root / "home" / "sweep"
        for what, name, value in (
            (sweep, "FOLDER", self.folder), (sweep, "HERE", self.root), (nightly, "HERE", self.root), (sweep, "fetch", mock.Mock()),
            (sweep, "room", mock.Mock(return_value=25)), (sweep, "CARDS", 2),
        ):
            patch = mock.patch.object(what, name, value)
            patch.start()
            self.addCleanup(patch.stop)

    def sweep(self, run=None, what="sizes", **options):
        with contextlib.redirect_stderr(io.StringIO()), mock.patch.object(sweep, "run", run or sweep.run):
            return sweep.sweep(what, **options)

    def theirs(self, count=200):
        path = self.root / "decisions.jsonl"
        made_up.write(path, count=count)
        return path

    def result(self, before="1010", after="1110"):
        return {"before": before, "after": after, "without": {CHIEF: "1000"}, "minutes": 2.0, "gb": 11}

    def test_a_card_has_one_run_at_a_time_and_none_stands_idle(self):
        busy, lock, most = set(), threading.Lock(), [0]

        def run(trial, person, zone, card):
            with lock:
                self.assertNotIn(card, busy)
                busy.add(card)
                most[0] = max(most[0], len(busy))
            time.sleep(0.005)
            with lock:
                busy.remove(card)
            return self.result()

        for what in ("quick", "sizes", "methods", "rates", "calls"):
            results = self.sweep(run, what)
            self.assertEqual({len(people) for people in results.values()}, {3}, what)
        self.assertEqual(most[0], 2)

    def test_one_that_fails_is_a_line_in_the_table(self):
        text = sweep.table(self.sweep(lambda trial, *_: {"failed": "out of memory"} if trial.method == "dpo" else self.result(), "methods"), False)
        self.assertIn("3 of 3 failed: out of memory", text)
        # Three people of four calls each: 9 of 12 right, 6 before, and 6 where Chief's pick was wrong.
        self.assertIn("6 of 12", text)
        self.assertIn("6 to 0, p 0.03", text)

    def test_what_has_not_begun_in_time_is_left_out(self):
        with mock.patch.object(sweep, "ALL_MINUTES", -1):
            text = sweep.table(self.sweep(lambda *_: self.fail("it began")), False)
        self.assertIn("no time left", text)

    def test_people_who_do_not_exist_are_asked_the_same_however_many_calls_they_learn_from(self):
        held, learned = {}, {}

        def run(trial, person, zone, card):
            older, newest = split(read(person)[0], sweep.HELD)
            held.setdefault(person.stem.split("-")[0], set()).add(json.dumps([question.asked for question in newest]))
            learned[trial.calls] = len(older)
            return self.result()

        self.sweep(run, "calls")
        self.assertEqual({len(same) for same in held.values()}, {1})
        self.assertEqual(len(held), 3)
        self.assertEqual(learned, {calls: calls for calls in learned})
        self.assertGreater(len(learned), 3)

    def test_their_newest_fifth_has_no_part_in_it(self):
        path, seen = self.theirs(), {}

        def run(trial, person, zone, card):
            seen[person.name] = person.read_text()
            return self.result()

        with path.open("rb") as theirs:
            self.sweep(run, zone=ZONE, theirs=theirs)
        for text in seen.values():
            for question in split(read(path)[0])[1]:
                self.assertNotIn(f'"{question.id}"', text)
        # Each was how the log stood at a moment: the first is all but the newest fifth, and each has less than the last.
        self.assertEqual([len({line.split('"')[3] for line in text.splitlines()}) for _, text in sorted(seen.items())], [160, 128, 103])

    def test_nothing_of_theirs_is_left_also_when_it_fails(self):
        def fails(*_):
            raise RuntimeError("it broke")

        for run in (lambda *_: self.result(), fails):
            with self.theirs().open("rb") as theirs, contextlib.suppress(RuntimeError):
                self.sweep(run, zone=ZONE, theirs=theirs)
            self.assertFalse(self.folder.exists())

    def test_a_run_reads_what_its_scripts_say(self):
        """The scripts are stand-ins that say what they were asked: each way asks the right one, and its marks are its own."""
        said = {"held": 4, "marks": {"asked alone": "1000", WAYS["beside"]: "1100", CHIEF: "0001"}}
        (self.root / "recall.py").write_text(f"import json, sys\nassert sys.stdin.read() == 'theirs'\nassert sys.argv[sys.argv.index('--newest') + 1] == '200'\nprint(json.dumps({said!r}))")
        (self.root / "train.py").write_text("import json, pathlib, sys\nout = pathlib.Path(sys.argv[sys.argv.index('--out') + 1])\nout.mkdir()\n(out / 'trained.json').write_text(json.dumps({'minutes': 1, 'gb': 9, 'asked': sys.argv}))")
        (self.root / "score.py").write_text(f"import json, sys\nout = sys.argv[sys.argv.index('--adapter') + 1]\nprint(json.dumps({{'marks': {{out: '1111', out + ' before': '0011', {CHIEF!r}: '0001'}}}}))")
        self.folder.mkdir(parents=True)
        person = self.folder / "person1.jsonl"
        person.write_text("theirs")
        with contextlib.redirect_stderr(io.StringIO()):
            near = sweep.run(sweep.Trial("Qwen/Qwen3.5-4B@1", "beside"), person, None, 1)
            learned = sweep.run(sweep.Trial("Qwen/Qwen3.5-4B@1", rate=5e-4, shown=8), person, None, 1)
        self.assertEqual((near["before"], near["after"], near["without"]), ("1000", "1100", {CHIEF: "0001"}))
        self.assertEqual((learned["before"], learned["after"], learned["gb"]), ("0011", "1111", 9))
        [trained] = self.folder.glob("*/trained.json")
        asked = json.loads(trained.read_text())["asked"]
        self.assertEqual([asked[asked.index(name) + 1] for name in ("--rate", "--shown", "--newest")], ["0.0005", "8", "200"])

    def test_a_script_that_fails_says_why_but_none_of_their_words(self):
        (self.root / "train.py").write_text("raise ValueError('Open the beta tonight?')")
        self.folder.mkdir(parents=True)
        trial, person = sweep.Trial("Qwen/Qwen3.5-4B@1"), self.folder / "person1.jsonl"
        self.assertIn("ValueError: Open the beta tonight?", sweep.run(trial, person, None, 0)["failed"])
        self.assertEqual(sweep.run(trial, person, ZONE, 0)["failed"], "train.py: ValueError")

    def test_when_it_is_stopped_what_it_started_is_too(self):
        (self.root / "train.py").write_text(f"import os, pathlib, time\npathlib.Path({str(self.root)!r}, f'started {{os.getpid()}}').touch()\ntime.sleep(600)")

        def stop_once_both_run():
            while len(list(self.root.glob("started *"))) < 2:
                time.sleep(0.01)
            os.kill(os.getpid(), signal.SIGTERM)

        self.addCleanup(signal.signal, signal.SIGTERM, signal.signal(signal.SIGTERM, nightly.stop("stopped")))
        threading.Thread(target=stop_once_both_run, daemon=True).start()
        with self.assertRaises(nightly.Stopped), self.theirs().open("rb") as theirs:
            self.sweep(zone=ZONE, theirs=theirs)
        self.assertEqual((sweep.RUNNING, self.folder.exists()), (set(), False))
        for started in self.root.glob("started *"):
            with self.assertRaises(ProcessLookupError):
                os.kill(int(started.name.split()[1]), 0)



class WithoutTheNetwork(unittest.TestCase):
    """On 2026-12-30 bitsandbytes fetched a compiled kernel as it was loaded, whichever was newest: the whole sweep was let out for its models."""

    def test_all_that_it_loads_is_offline_and_reaches_nothing_whatever_the_environment_says(self):
        look = """
import os, sys
reached = []
sys.addaudithook(lambda what, _: reached.append(what) if what in ("socket.connect", "socket.getaddrinfo") else None)
import sweep
print(os.environ["HF_HUB_OFFLINE"], reached)
"""
        with tempfile.TemporaryDirectory() as cache:
            env = {**os.environ, "HF_HOME": cache, "HF_HUB_OFFLINE": "0"}
            told = subprocess.run([sys.executable, "-c", look], cwd=Path(__file__).parent, env=env, capture_output=True, text=True)
        self.assertEqual((told.returncode, told.stdout.strip()), (0, "1 []"), told.stderr[-2000:])

    def test_a_model_is_fetched_by_a_process_that_loads_nothing_else(self):
        with mock.patch.object(model.subprocess, "run") as ran:
            model.fetch(model.NINE + model.IN_4_BITS)
        (_, how, code, *named), options = ran.call_args.args[0], ran.call_args.kwargs
        self.assertEqual((how, named), ("-c", model.NINE.split("@")))
        self.assertEqual((options["env"]["HF_HUB_OFFLINE"], options["check"], os.environ["HF_HUB_OFFLINE"]), ("0", True, "1"))
        self.assertEqual([line for line in code.splitlines() if "import" in line], ["import sys", "from huggingface_hub import snapshot_download"])


if __name__ == "__main__":
    unittest.main()

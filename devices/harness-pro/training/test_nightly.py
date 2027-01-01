"""A night has the better of the two ways used, and leaves none of the person's words behind."""

import contextlib
import io
import json
import os
import stat
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

import made_up
import nightly
from score import CHIEF, PROPOSED, RECALLED

ZONE = "Asia/Tokyo"
HERE = Path(__file__).parent


class ANight(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name).resolve()
        # A lock of its own: a real night may be running here, and would hold these up until it ends.
        here = mock.patch.object(nightly, "HERE", self.root)
        here.start()
        self.addCleanup(here.stop)
        self.folder = self.root / "people" / "one"
        self.decisions = self.root / "decisions.jsonl"
        made_up.write(self.decisions, count=200)
        self.asked = []

    def night(self, new=30, recalled=20, fails=None, count=None, others=10, seed=None, held=80, heard=0, **options):
        """A night with a stand-in for the two scripts that need the model. The numbers are what each has right: of the same
        calls from the first on, so that whichever has more had every one of the other's too. Of the newest `heard` beside them the new one has all."""

        def run(name, *arguments, work):
            given = [str(argument) for argument in arguments]
            self.asked.append((name, given))
            if fails and fails[0] in (name, given[-1]):
                raise fails[1]
            if name == "train.py":
                out = Path(given[given.index("--out") + 1])
                out.mkdir()
                (out / "weights").write_text(f"learned from {'all' if '--all' in given else 'the older'}, seed {seed or 1}")
                return ""
            right = {given[given.index("--adapter") + 1]: new, CHIEF: recalled, RECALLED: recalled, PROPOSED: others, "always the first": others, "the most common": others + 1}
            return json.dumps({"held": held, "marks": {name: "1" * count + "0" * (held - count) + ("1" if name in (given[given.index("--adapter") + 1], CHIEF) else "0") * heard for name, count in right.items()}}) + "\n"

        if count or seed:
            made_up.write(self.decisions, count=count or 200, seed=seed or 1)
        with self.decisions.open("rb") as decisions, contextlib.redirect_stdout(io.StringIO()) as out:
            code = nightly.night(self.folder, ZONE, decisions=decisions, run=options.pop("run", run), **options)
        line = json.loads((self.folder / "runs.jsonl").read_text().splitlines()[-1])
        self.assertEqual(out.getvalue(), f"{line['did']}: {line['used']} is used\n")
        self.assertFalse((self.folder / "work").exists())
        return code, line

    def kept(self):
        adapter = self.folder / "adapter" / "weights"
        return adapter.read_text() if adapter.exists() else None


class Night(ANight):
    def test_where_training_is_better_the_one_that_learned_from_all_is_used(self):
        """What was judged has not seen the newest calls, which say most of what the person is like now."""
        code, line = self.night(new=21, recalled=20)
        self.assertEqual((code, self.kept(), line["used"]), (0, "learned from all, seed 1", "trained"))
        self.assertEqual(line["did"], "recalled 20, trained 21 of the same 80 calls (1 to 0, p 1.00)")
        self.assertEqual([(name, "--all" in given) for name, given in self.asked], [("train.py", False), ("score.py", False), ("train.py", True)])

    def models(self):
        """What lies in the folder of the one in use."""
        return {str(path.relative_to(self.folder / "adapter")): path.read_text() for path in (self.folder / "adapter").rglob("weights")}

    def test_the_one_that_was_judged_is_not_kept(self):
        """It has not seen the newest calls. A folder of before 2026-12-31 has one in it, and the next night leaves it out."""
        self.night(seed=1)
        self.assertEqual(self.models(), {"weights": "learned from all, seed 1"})
        old = self.folder / "adapter" / "judged"
        old.mkdir()
        (old / "weights").write_text("learned from the older, seed 0")
        self.night(seed=2)
        self.assertEqual(self.models(), {"weights": "learned from all, seed 2"})
        self.assertEqual(len([*self.folder.glob("adapter-*")]), 1)

    def test_a_night_says_nothing_of_deciding_alone(self):
        self.assertFalse({*self.night()[1]} & {"alone", "own"})

    def test_a_night_that_ends_between_its_two_trainings_leaves_the_old_one(self):
        self.night(seed=1)
        before = self.models()
        code, line = self.night(seed=2, fails=("--all", nightly.Stopped("stopped")))
        self.assertEqual((code, line["used"], self.models()), (1, "trained", before))

    def test_the_newest_two_fifths_judge_it(self):
        """With one, a model that is better by 3 in 100 loses one night in five, by luck alone."""
        _, line = self.night(count=200)
        self.assertEqual((line["learned"], line["held"]), (120, 80))
        self.assertEqual([given[given.index("--newest") + 1] if "--newest" in given else None for _, given in self.asked], ["80", "80", None])

    def test_of_very_many_the_newest_thousand_judge_it_and_all_the_older_ones_teach_it(self):
        _, line = self.night(count=3000, held=1000)
        self.assertEqual((line["answered"], line["learned"], line["held"]), (3000, 2000, 1000))
        self.assertEqual([given[given.index("--newest") + 1] if "--newest" in given else None for _, given in self.asked], ["1000", "1000", None])

    def test_it_says_how_many_were_known_when_it_began(self):
        """Chief counts all of them, and here some are set aside: held against these it would have it learn every hour."""
        self.assertEqual(self.night(knew=260)[1]["knew"], 260)
        self.assertEqual(self.night(knew=270)[1]["knew"], 270)
        self.assertNotIn("knew", self.night(seed=2)[1])

    def test_it_says_how_often_it_was_right_where_they_had_chiefs_pick(self):
        self.assertEqual(self.night()[1]["seen"], {"of": 0, "right": 0})
        # Of the 190 others the newest 76 judge it: with these ten that is all from place 114 on. The first 30 of the 86 are right: 25 of the others, and five of the ten.
        self.heard(lambda place: 139 <= place < 149)
        line = self.night(held=86)[1]
        self.assertEqual((line["seen"], line["held"], line["right"]["trained"]), ({"of": 10, "right": 5}, 76, 25))

    def heard(self, which):
        """They had heard Chief's pick before these calls, by their place."""
        lines = [json.loads(line) for line in self.decisions.read_text().splitlines()]
        order = {id: place for place, id in enumerate(dict.fromkeys(line["id"] for line in lines if "call" in line))}
        self.decisions.write_text("".join(json.dumps({**line, **({"afterView": True} if "call" in line and which(order[line["id"]]) else {})}) + "\n" for line in lines))

    def own(self, which, **more):
        """They answered these in a way of their own, by their place."""
        lines = [json.loads(line) for line in self.decisions.read_text().splitlines()]
        order = {id: place for place, id in enumerate(dict.fromkeys(line["id"] for line in lines if "call" in line))}
        self.decisions.write_text("".join(json.dumps({**line, **({"call": None, "words": "neither, sell it", **more} if "call" in line and which(order[line["id"]]) else {})}) + "\n" for line in lines))

    def test_a_call_in_their_own_way_is_learned_from_and_judges_nobody(self):
        """No pick can be right about it, and the number that a person sees must not fall because more is counted."""
        made_up.write(self.decisions, count=200)
        # Fifty to learn from, and ten among those that judge it: of the 140 with an option the newest 56 do, from place 134 on.
        self.own(lambda place: place < 50 or 140 <= place < 150)
        _, line = self.night(new=30, recalled=20, held=66)
        self.assertEqual((line["answered"], line["learned"], line["held"]), (200, 134, 56))
        # The stand-in has the first so many right: ten of these are theirs, and count for nobody.
        self.assertEqual((line["right"]["trained"], line["right"][RECALLED]), (20, 10))
        self.assertEqual(line["did"], "recalled 10, trained 20 of the same 56 calls (10 to 0, p 0.00)")
        self.assertEqual([given[given.index("--newest") + 1] for name, given in self.asked if "--newest" in given], ["66", "66"])

    def test_what_is_against_the_agent_and_after_a_pick_is_said_of_calls_with_an_option(self):
        lines = [json.loads(line) for line in self.decisions.read_text().splitlines()]
        calls = {line["id"]: line["call"] for line in lines if "call" in line}
        self.decisions.write_text("".join(json.dumps({**line, "proposed": calls[line["id"]]}) + "\n" for line in lines))
        self.own(lambda place: 120 <= place < 130, afterView=True)
        self.own(lambda place: 185 <= place < 190)
        _, line = self.night(held=89)
        self.assertEqual((line["held"], line["seen"], line["against"]), (74, {"of": 0, "right": 0}, {"of": 0, "right": 0}))

    def test_who_mostly_goes_their_own_way_has_too_few_that_judge_it(self):
        self.own(lambda place: place % 5)
        _, line = self.night()
        self.assertEqual((line["did"], line["held"], line["answered"], self.asked), ("not enough yet, 16 of 40 calls held out", 16, 200, []))

    def test_what_they_decided_after_they_heard_a_pick_judges_nobody(self):
        """They mostly go along with it: a worse model kept its place by the calls that it had made itself."""
        made_up.write(self.decisions, count=300)
        self.heard(lambda place: place >= 150)
        _, line = self.night(new=25, recalled=30, held=60, heard=150)
        self.assertEqual((line["answered"], line["learned"], line["held"], line["used"]), (300, 90, 60, "recalled"))
        self.assertEqual(line["did"], "recalled 30, trained 25 of the same 60 calls (0 to 5, p 0.06)")
        self.assertEqual((line["right"]["trained"], line["seen"]), (25, {"of": 150, "right": 150}))
        # Both scripts part them at the same moment as it does here.
        self.assertEqual([given[given.index("--newest") + 1] for _, given in self.asked], ["210", "210"])
        # As it is without them, but for what the model learned from.
        self.folder = self.root / "people" / "two"
        _, alone = self.night(new=25, recalled=30, held=60, count=150)
        self.assertEqual([alone[key] for key in ("did", "right", "held", "learned", "against", "used")], [line[key] for key in ("did", "right", "held", "learned", "against", "used")])

    def test_where_they_heard_every_pick_what_is_used_stays_used(self):
        self.night()
        made_up.write(self.decisions, count=300, seed=2)
        self.heard(lambda place: True)
        self.asked = []
        _, line = self.night()
        self.assertEqual((line["did"], line["used"], line["answered"], self.asked, self.kept()), ("not enough yet, 0 of 40 calls held out", "trained", 300, [], "learned from all, seed 1"))

    def test_it_says_how_often_it_was_right_where_they_went_against_what_the_agent_proposed(self):
        """Going along with it has three of four right: what a model of their own is for is the fourth."""
        self.assertEqual(self.night()[1]["against"], {"of": 0, "right": 0})
        lines = [json.loads(line) for line in self.decisions.read_text().splitlines()]
        calls = {line["id"]: line["call"] for line in lines if "call" in line}
        order = {id: place for place, id in enumerate(calls)}
        # What it proposes is theirs up to the 145th, another option in the next ten, and none of them after that.
        proposes = lambda id: calls[id] if order[id] < 145 else 1 - min(calls[id], 1) if order[id] < 155 else -1
        self.decisions.write_text("".join(json.dumps({**line, "proposed": proposes(line["id"])}) + "\n" for line in lines))
        self.assertEqual(self.night()[1]["against"], {"of": 10, "right": 5})

    def test_it_says_apart_how_often_each_way_was_right_of_what_chief_brought_them(self):
        """That is what it is asked. What they write to an agent of their own accord nobody foresees, and most calls are of that kind."""
        self.assertEqual(self.night()[1]["brought"], {"of": 80, "trained": 30, RECALLED: 20, PROPOSED: 10})
        lines = [json.loads(line) for line in self.decisions.read_text().splitlines()]
        order = {id: place for place, id in enumerate(dict.fromkeys(line["id"] for line in lines if "call" in line))}
        # Chief brought every fourth of them, and the others were read out of what they typed.
        self.decisions.write_text("".join(json.dumps({**line, "imported": order[line["id"]] % 4 > 0}) + "\n" for line in lines))
        _, line = self.night()
        self.assertEqual((line["held"], line["brought"]), (80, {"of": 20, "trained": 8, RECALLED: 5, PROPOSED: 3}))

    def test_a_night_has_as_long_as_what_it_learns_from_takes(self):
        """Two hours, and a minute more for every 40 calls, from when it has read them."""
        given, alarm = [], nightly.signal.setitimer
        with mock.patch.object(nightly.signal, "setitimer", lambda which, seconds: (given.append(seconds), alarm(which, seconds))):
            self.night(count=2000)
            self.assertEqual(given, [120 * 60, 170 * 60, 0])
            # And eight hours at most: 100,000 made-up ones had a card for nineteen.
            del given[:]
            with mock.patch.object(nightly, "CALLS_A_MINUTE", 1):
                self.night(count=2000, seed=2)
        self.assertEqual(given, [120 * 60, 480 * 60, 0])

    def test_what_is_as_good_or_worse_is_not_used(self):
        for number, (new, recalled, said) in enumerate(((20, 20, "(0 to 0, p 1.00)"), (15, 30, "(0 to 15, p 0.00)")), 1):
            _, line = self.night(new=new, recalled=recalled, seed=number)
            self.assertEqual((self.kept(), line["used"]), (None, "recalled"))
            self.assertIn(said, line["did"])

    def test_what_needs_no_model_does_not_judge_which_way_is_used(self):
        """Without the trained one they would go by recalling, which is far worse here."""
        for number, others in enumerate((30, 40), 1):
            _, line = self.night(new=30, recalled=10, others=others, seed=number)
            self.assertEqual((self.kept(), line["used"], line["right"][PROPOSED]), (f"learned from all, seed {number}", "trained", others))

    def test_each_night_that_shows_it_again_leaves_one_new_adapter(self):
        for number in (1, 2, 3):
            self.night(seed=number)
            self.assertEqual(self.kept(), f"learned from all, seed {number}")
        self.assertEqual(len(list(self.folder.glob("adapter-*"))), 1)

    def test_recalling_is_used_again_once_it_is_as_good(self):
        """The newest calls are others each night, and recalling has more to go by each day."""
        self.assertEqual(self.night(new=30, recalled=20)[1]["used"], "trained")
        self.assertEqual(self.night(new=30, recalled=30, seed=2)[1]["used"], "recalled")

    def test_the_same_decisions_again_do_no_work(self):
        self.night()
        before, self.asked = self.kept(), []
        code, line = self.night(new=40)
        self.assertEqual((code, line["did"], line["used"], self.asked, self.kept()), (0, "nothing new", "trained", [], before))

    def test_the_same_decisions_read_anew_are_learned_again(self):
        self.night()
        lines = [json.loads(line) for line in self.decisions.read_text().splitlines()]
        # How surely a call was read is no part of what it learns from, and which option it was is.
        self.decisions.write_text("".join(json.dumps({**line, "read": 0.9}) + "\n" for line in lines))
        self.assertEqual(self.night()[1]["did"], "nothing new")
        self.decisions.write_text("".join(json.dumps({**line, **({"call": 1 - min(line["call"], 1)} if "call" in line else {})}) + "\n" for line in lines))
        self.assertNotEqual(self.night()[1]["did"], "nothing new")

    def test_the_same_decisions_after_a_failure_are_tried_again(self):
        self.night(fails=("train.py", nightly.Stopped("train.py failed")))
        self.assertEqual(self.night()[1]["used"], "trained")

    def test_half_a_line_costs_that_line_alone(self):
        """As a cut in the power leaves it: the next was written behind it, and both were gone, and each night after them failed."""
        self.night()
        with open(self.folder / "runs.jsonl", "a") as runs:
            runs.write('{"at": "2026-12-29T03')
        self.assertEqual(self.night()[1]["did"], "nothing new")
        self.assertEqual(len(nightly.runs_of(self.folder)), 2)

    def test_of_many_years_the_newest_nights_are_kept(self):
        with mock.patch.object(nightly, "KEPT", 3):
            for _ in range(5):
                self.night()
        self.assertEqual([run["did"] for run in nightly.runs_of(self.folder)], ["nothing new"] * 4)

    def test_too_few_decisions_train_nothing(self):
        code, line = self.night(count=60)
        self.assertEqual((code, line["did"], line["used"], self.asked), (0, "not enough yet, 24 of 40 calls held out", "recalled", []))

    def test_a_night_that_fails_leaves_all_as_it_was_and_says_why(self):
        self.night(new=30)
        for number, (where, error, said) in enumerate((
            ("train.py", nightly.Stopped("train.py failed"), "nothing changed, train.py failed"),
            ("score.py", ValueError("Open the beta to everyone tonight?"), "nothing changed, ValueError at test_nightly.py:"),
            ("--all", nightly.Stopped("train.py failed"), "nothing changed, train.py failed"),
        ), 2):
            code, line = self.night(fails=(where, error), seed=number)
            self.assertEqual((code, self.kept(), line["used"]), (1, "learned from all, seed 1", "trained"))
            self.assertTrue(line["did"].startswith(said), line)

    def test_an_error_never_tells_their_words(self):
        with contextlib.redirect_stderr(io.StringIO()) as err:
            self.night(fails=("score.py", ValueError("Open the beta to everyone tonight?")))
        self.assertNotIn("beta", (self.folder / "runs.jsonl").read_text() + err.getvalue())

    def test_what_a_dead_run_left_is_removed(self):
        (self.folder / "work" / "new").mkdir(parents=True)
        (self.folder / "work" / "new" / "weights").write_text("half of an adapter")
        self.night(new=30)
        self.assertEqual(self.kept(), "learned from all, seed 1")

    def test_the_folder_is_theirs_alone(self):
        self.folder.mkdir(parents=True, mode=0o755)
        self.night()
        for path in [self.folder, *self.folder.rglob("*")]:
            self.assertEqual(stat.S_IMODE(path.lstat().st_mode) & 0o077 if not path.is_symlink() else 0, 0, path)

    def test_their_own_file_stays(self):
        before = self.decisions.read_bytes()
        self.night()
        self.assertEqual(self.decisions.read_bytes(), before)

    def test_no_words_of_theirs_are_kept(self):
        self.night()
        kept = "".join(path.read_text() for path in self.folder.rglob("*") if path.is_file())
        for word in ("Release", "Lantern", "checks pass"):
            self.assertIn(word, self.decisions.read_text())
            self.assertNotIn(word, kept)

    def test_little_disk_is_a_reason_to_stop(self):
        with mock.patch.object(nightly.shutil, "disk_usage", return_value=mock.Mock(free=1e9)):
            code, line = self.night()
        self.assertEqual((code, line["did"], self.asked), (1, "nothing changed, less than 5 GB free", []))


class ForReal(ANight):
    """The real processes, with a script that never ends in place of train.py."""

    def test_a_run_that_takes_too_long_is_ended_with_all_it_started(self):
        (self.root / "train.py").write_text(
            "import os, subprocess, sys, time\n"
            "child = subprocess.Popen(['sleep', '600'])\n"
            f"open({str(self.root / 'started')!r}, 'w').write(f'{{os.getpid()}} {{child.pid}}')\n"
            "time.sleep(600)\n"
        )
        code, line = self.night(minutes=0.02, run=nightly.script)
        self.assertEqual((code, line["did"]), (1, "nothing changed, out of time, after 0.02 minutes"))
        for pid in map(int, (self.root / "started").read_text().split()):
            with self.assertRaises(ProcessLookupError):
                for _ in range(200):
                    os.kill(pid, 0)
                    time.sleep(0.01)

    def test_a_script_that_fails_says_by_which_error_and_none_of_their_words(self):
        (self.root / "bad.py").write_text("raise ValueError('Open the beta to everyone tonight?')\n")
        with self.assertRaises(nightly.Stopped) as stopped:
            nightly.script("bad.py", work=self.root)
        self.assertEqual(str(stopped.exception), "bad.py failed, ValueError")

    def test_the_error_is_found_among_what_else_was_printed_and_is_never_a_word_of_theirs(self):
        bar = "import sys\nsys.stderr.write('\\r  0%|          | 0/90 [00:00<?, ?it/s]')\n"
        behind = "import atexit\natexit.register(lambda: sys.stderr.write('\\r  0%|          | 0/90 [00:02<?, ?it/s]\\n'))\n"
        for ends, name in [
            ("raise OSError(30, 'Read-only file system', '/root/.triton')", ", OSError"),
            ("class OutOfMemoryError(RuntimeError): __module__ = 'torch'\nraise OutOfMemoryError('CUDA out of memory.')", ", torch.OutOfMemoryError"),
            ("raise ValueError('Not read:\\nMum: shall we sell the house?\\nBeta')", ", ValueError"),
            ("try: open('/none/here')\nexcept OSError as error: raise KeyError('Kim') from error", ", KeyError"),
            ("assert False", ", AssertionError"),
            # No error at all, and then nobody knows what it is that was printed.
            ("sys.exit('Kim: open the beta')", ""),
        ]:
            with self.subTest(ends):
                (self.root / "bad.py").write_text(f"{bar}{behind}{ends}\n")
                with self.assertRaises(nightly.Stopped) as stopped:
                    nightly.script("bad.py", work=self.root)
                self.assertEqual(str(stopped.exception), f"bad.py failed{name}")

    def test_a_script_sees_no_network_and_writes_in_the_work_folder(self):
        (self.root / "look.py").write_text("import json, os, tempfile\nprint(json.dumps({'offline': os.environ['HF_HUB_OFFLINE'], 'cache': os.environ['HF_DATASETS_CACHE'], 'temporary': tempfile.gettempdir()}))")
        work = self.root / "work"
        work.mkdir()
        self.assertEqual(json.loads(nightly.script("look.py", work=work)), {"offline": "1", "cache": str(work), "temporary": str(work)})

    def test_two_at_once_take_turns(self):
        """The second starts once the first is done: both leave their line, and neither removes the other's work."""
        # A process each, as they are: a lock is a process's.
        script = (
            "import sys, pathlib; sys.path.insert(0, sys.argv[1]); import nightly\n"
            "import test_nightly, json, time\n"
            "marks = nightly.HERE = pathlib.Path(sys.argv[3])\n"
            "def run(name, *arguments, work):\n"
            "    mark = marks / 'inside'\n"
            "    mark.touch(exist_ok=False)\n"
            "    time.sleep(0.1)\n"
            "    mark.unlink()\n"
            "    if name == 'train.py': pathlib.Path(arguments[arguments.index('--out') + 1]).mkdir(); return ''\n"
            "    return json.dumps({'held': 80, 'marks': {str(work / 'new'): '1' * 30 + '0' * 50, 'recalled': '1' * 18 + '0' * 62, 'what the agent proposes': '0' * 80}})\n"
            "sys.exit(nightly.night(pathlib.Path(sys.argv[2]), 'UTC', run=run))\n"
        )
        folders = [self.root / "people" / name for name in ("one", "two")]
        with self.decisions.open("rb") as one, self.decisions.open("rb") as two:
            started = [subprocess.Popen([sys.executable, "-c", script, HERE, folder, self.root], stdin=given, stdout=subprocess.DEVNULL) for folder, given in zip(folders, (one, two))]
            self.assertEqual([process.wait(60) for process in started], [0, 0])
        for folder in folders:
            self.assertEqual(json.loads((folder / "runs.jsonl").read_text())["used"], "trained")


if __name__ == "__main__":
    unittest.main()

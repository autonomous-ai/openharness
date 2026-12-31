"""One person's night: learn from their decisions, and say what Chief's pick is to be made with: recalled, by their past calls
beside the question, or trained, where that is better on the newest calls, which neither has seen. What is used is then
trained the same way on all of them, as what it learned is worth most right after: of one person's calls that had been read
surely, it had 90% in the first week and 83% after two (2026-12-30).

    nightly.py people/kim --zone Asia/Tokyo < decisions.jsonl      as serve.py does it, once they are sent

The folder is that person's alone. It keeps `adapter`, the newest that is used, in it `judged`, the one that was judged, where Chief
may decide by it, and `runs.jsonl`, a line for each run. The
decisions come in by standard input: the run works on its own copy, which is gone when it ends, however it ends. It prints
one line, with none of their words.
"""

import argparse
import fcntl
import hashlib
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import time
from contextlib import contextmanager, suppress
from datetime import datetime, timezone
from pathlib import Path

from dataset import is_option, is_own_way, read, split
from score import CHIEF, ENOUGH, RECALLED, beside, judges_the_bar

HERE = Path(__file__).parent
# So long a night has, and a minute more for every so many calls: it learns from them twice, and asks. 2,439 took a card of 24 GB 28 minutes (2026-12-30).
# Eight hours at most, which 14,400 calls come to: no person we know has as many, and 100,000 tiny made-up ones had a card for nineteen (2026-12-31).
MINUTES, CALLS_A_MINUTE, MOST_MINUTES = 120, 40, 480
# How many of their calls judge what learned from the older ones. Better by 3 in 100, as one person's own model was, it has
# more of 400 right than recalling 19 times in 20, and of 200 nine times in ten. A thousand judge it well enough: the older ones teach it.
HELD, MOST_HELD = 0.4, 1000
FREE_GB = 5
# What the one that was judged is called, in the folder of the one that is used.
JUDGED = "judged"


class Stopped(Exception):
    """Why a run ended before its end."""


def stop(why):
    def stopped(*_):
        raise Stopped(why)
    return stopped


@contextmanager
def alone():
    """One at a time on a card, whoever it is for: the next one waits its turn."""
    with open(HERE / f".lock{os.environ.get('CUDA_VISIBLE_DEVICES', '0')}", "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        yield


def inside(work):
    """What a script is started with: nothing is fetched, and what the libraries write beside goes into `work`."""
    return {**os.environ, "TMPDIR": str(work), "HF_DATASETS_CACHE": str(work), "HF_HUB_OFFLINE": "1", "TOKENIZERS_PARALLELISM": "false"}


def script(name, *arguments, work):
    """Runs one of the scripts beside this one."""
    with subprocess.Popen(
        [sys.executable, HERE / name, *map(str, arguments)],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        start_new_session=True,
        env=inside(work),
    ) as child:
        try:
            out, told = child.communicate()
        except BaseException:
            os.killpg(child.pid, signal.SIGKILL)
            raise
    if child.returncode:
        # The error's name alone: the rest of it may hold their words, on lines of their own too. So it is the first line behind the last traceback that is not
        # indented, and never one from the end, where a bar of progress stands as well.
        _, _, behind = told.rpartition("Traceback (most recent call last):\n")
        error = re.match(r"(?:[ \t].*\n|\n)+([A-Za-z_][\w.]*)(?::|$)", behind, re.MULTILINE)
        raise Stopped(f"{name} failed" + (f", {error[1]}" if error else ""))
    return out


# More than a year of nights.
KEPT = 400


def runs_of(folder):
    """What its nights left, the oldest first. A line that was cut off as it was written is passed over."""
    runs = []
    with suppress(FileNotFoundError):
        for line in (folder / "runs.jsonl").read_text(errors="replace").splitlines():
            with suppress(ValueError):
                runs.append(json.loads(line))
    return [run for run in runs if isinstance(run, dict)]


def add_run(folder, run):
    """Written whole or not at all."""
    new = folder / "runs.new"
    new.write_text("".join(json.dumps(one) + "\n" for one in [*runs_of(folder)[-KEPT:], {"at": f"{datetime.now(timezone.utc):%Y-%m-%dT%H:%M:%SZ}", **run}]))
    new.replace(folder / "runs.jsonl")


def used_in(folder):
    """What the last night said is to be used."""
    return next((run["used"] for run in reversed(runs_of(folder)) if "used" in run), RECALLED)


def use(new, folder):
    """The new adapter in place of the one in use: at every moment `adapter` is one of the two, whole."""
    kept = folder / f"adapter-{datetime.now(timezone.utc):%Y%m%dT%H%M%S%f}"
    new.rename(kept)
    # On the disk, whole, before anything says that it is used: a cut in the power leaves the one or the other.
    os.sync()
    link = folder / "work" / "link"
    link.symlink_to(kept.name)
    link.replace(folder / "adapter")
    for old in folder.glob("adapter-*"):
        if old != kept:
            shutil.rmtree(old)


def judges(question):
    """Whether it says which way is better: they took an option, and had not heard Chief's pick."""
    return not question.seen and not is_own_way(question)


def learn(folder, zone, base, run, knew, begins):
    """What was done, and its numbers. `begins` is told how many it learns from. `knew`: how many their Chief had as it sent them."""
    work = folder / "work"
    decisions, before = work / "decisions.jsonl", (runs_of(folder) or [{}])[-1]
    questions, _ = read(decisions)
    begins(len(questions))
    # Every call is learned from, and only those judge that they made without having heard Chief's pick. They mostly go along with it, and it was then right by its
    # own word: of made-up people who do so 19 times in 20, one that was right 6 times in 10 kept its place against recalling with 7 (2026-12-31).
    # And only those with an option judge which way is used: no pick can be right where they went a way of their own. These are held out with the others, for the bar.
    unheard = [question for question in questions if judges(question)]
    newest = min(int(HELD * len(unheard)), MOST_HELD)
    train, held = split(questions, sum(question.at >= unheard[-newest].at for question in questions)) if newest else (questions, [])
    judged = [question for question in held if judges(question)]
    did = {"answered": len(questions), "newest": questions[-1].at.isoformat() if questions else None, "learned": len(train), "held": len(judged), "used": used_in(folder), **({} if knew is None else {"knew": knew})}
    if len(judged) < 2 * ENOUGH:
        return {"did": f"not enough yet, {len(judged)} of {2 * ENOUGH} calls held out", **did}
    # All that it learns from, and what the bar is found with: the same call may have been read anew.
    did["of"] = hashlib.sha256(repr([base, questions]).encode()).hexdigest()[:16]
    if before.get("of") == did["of"]:
        return {"did": "nothing new", **did}
    if shutil.disk_usage(folder).free < FREE_GB * 1e9:
        raise Stopped(f"less than {FREE_GB} GB free")

    new, whole = work / "new", work / "whole"
    options = ["--base", base] if base else []
    run("train.py", decisions, "--zone", zone, "--newest", len(held), *options, "--out", new, work=work)
    told = json.loads(run("score.py", decisions, "--zone", zone, "--newest", len(held), "--recalled", "--json", "--adapter", new, work=work).splitlines()[-1])
    each = {"trained": told["marks"].pop(str(new)), **told["marks"]}
    marks = {name: "".join(mark for question, mark in zip(held, mark_of, strict=True) if judges(question)) for name, mark_of in each.items()}
    right = {name: mark.count("1") for name, mark in marks.items()}
    # How far a pick that they heard sways them: far more right here than of the others says so.
    saw = [mark for question, mark in zip(held, each["trained"], strict=True) if question.seen and not is_own_way(question)]
    # What a model of their own is for: whoever goes by what the agent proposes has none of these.
    against = [mark for question, mark in zip(judged, marks["trained"], strict=True) if is_option(question.asked["proposed"], question.asked["options"]) and question.asked["proposed"] != question.call]
    # Of those that judged the bar, how many were in a way of their own.
    own = sum(judges_the_bar(question) and is_own_way(question) for question in held)
    # Better than recalling, and than what the agent proposes, the first and the most common option, which need no model at all.
    is_used = right["trained"] > max(count for name, count in right.items() if name not in ("trained", CHIEF))
    if is_used:
        # The one that was judged has not seen the newest calls, which say most of what they are like now.
        run("train.py", decisions, "--zone", zone, *options, "--out", whole, "--all", work=work)
        if told["alone"][str(new)]:
            # The bar holds for the model that it was found with: how sure one is of the same question differs from one training to the next. On 507 calls of one
            # person another model took from 0 to 75 in 100 by it, 83 in 100 of them right, and its own 21, 88 right (2026-12-31). So that one says whether Chief
            # may decide alone, and lies in the other's folder: one step puts both in place.
            new.rename(whole / JUDGED)
        use(whole, folder)
    compared = f"{RECALLED} {right[RECALLED]}, trained {right['trained']} of the same {len(judged)} calls ({beside(marks['trained'], marks[RECALLED])})"
    return {**did, "did": compared, "right": right, "seen": {"of": len(saw), "right": saw.count("1")}, "against": {"of": len(against), "right": against.count("1")}, "own": own, "alone": told["alone"][str(new)] if is_used else None, "used": "trained" if is_used else RECALLED}


def night(folder, zone, base=None, decisions=sys.stdin.buffer, minutes=None, run=script, knew=None):
    os.umask(0o077)
    folder.mkdir(parents=True, exist_ok=True)
    folder.chmod(0o700)
    began, work, failed = time.monotonic(), folder / "work", False
    signal.signal(signal.SIGTERM, stop("stopped"))

    def begins(count=0):
        """From now on it has as long as so many calls take."""
        most = minutes or min(MINUTES + count // CALLS_A_MINUTE, MOST_MINUTES)
        signal.signal(signal.SIGALRM, stop(f"out of time, after {most} minutes"))
        signal.setitimer(signal.ITIMER_REAL, most * 60)

    begins()
    try:
        with alone():
            try:
                # A run that lost its power could not clean up after itself.
                shutil.rmtree(work, ignore_errors=True)
                work.mkdir()
                with open(work / "decisions.jsonl", "wb") as copy:
                    shutil.copyfileobj(decisions, copy)
                did = learn(folder, zone, base, run, knew, begins)
            finally:
                # Nothing may cut this short: it is what removes their words.
                signal.setitimer(signal.ITIMER_REAL, 0)
                signal.signal(signal.SIGTERM, signal.SIG_IGN)
                shutil.rmtree(work, ignore_errors=True)
    except (Stopped, KeyboardInterrupt) as why:
        did, failed = {"did": f"nothing changed, {why or 'stopped'}"}, True
    except Exception as error:
        # Its name and place alone: its message may hold a person's words.
        at = error.__traceback__
        while at.tb_next:
            at = at.tb_next
        did, failed = {"did": f"nothing changed, {type(error).__name__} at {Path(at.tb_frame.f_code.co_filename).name}:{at.tb_lineno}"}, True
    # A night that failed changes nothing: what was used is used.
    did.setdefault("used", used_in(folder))
    add_run(folder, {**did, "minutes": round((time.monotonic() - began) / 60, 1)})
    print(f"{did['did']}: {did['used']} is used")
    return 1 if failed else 0


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Learn from one person's decisions, given on standard input.")
    parser.add_argument("folder", type=Path, help="the person's own, such as people/kim")
    parser.add_argument("--zone", required=True, help="where the person lives, such as Asia/Tokyo")
    parser.add_argument("--base", help="another model than this computer's own")
    parser.add_argument("--knew", type=int, help="how many their Chief had as it sent them, which it is told again")
    given = parser.parse_args()
    sys.exit(night(given.folder.resolve(), given.zone, given.base, knew=given.knew))

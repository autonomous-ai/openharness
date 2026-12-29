"""Which model, which method, how fast, and from how many calls on: each way learns from the same decisions and is asked for
the same held-out calls, on every card there is at once. It ends by itself, with one table.

    sweep.py quick                                             does it all work here: the smallest model, minutes
    sweep.py sizes --zone Asia/Ho_Chi_Minh < decisions.jsonl   on a person's own, as they stood at three earlier moments
    sweep.py sizes | methods | rates | calls                   on three people who do not exist, 200 held out of each

A person's newest fifth has no part in it: nightly.py judges by that, and what is chosen here must not be chosen by it.
"""

import argparse
import json
import os
import shutil
import signal
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass
from pathlib import Path
from queue import Queue

os.environ["HF_HUB_OFFLINE"] = "0"  # to fetch the models; what trains is offline, as ever

import torch

CARDS = max(1, torch.cuda.device_count())  # before model.py, which lets a run see one

import made_up
from dataset import moments, read
from model import FOUR, HERE, IN_4_BITS, NINE, SMALLEST, TWENTY_SEVEN, device, fetch, room
from nightly import alone, inside, stop
from recall import WAYS
from score import CHIEF, beside, said
from train import METHODS, RATE, SHOWN

FOLDER = HERE / "home" / "sweep"
# Of one run, and of them all: what has not begun by then is left out, and the table says so.
MINUTES, ALL_MINUTES = 30, 120
PEOPLE, HELD, CALLS = 3, 200, 160
RUNNING = set()


@dataclass(frozen=True)
class Trial:
    """One way to have the person's call: a method of train.py, or past calls beside the question (recall.py)."""

    base: str
    method: str = "sft"
    calls: int = CALLS
    rate: float = RATE
    shown: int = SHOWN

    @property
    def model(self):
        return self.base.split("/")[1].split("@")[0] + (" 4 bits" if self.base.endswith(IN_4_BITS) else "")

    @property
    def name(self):
        return f"{self.model}-{self.method}-{self.calls}-{self.rate}-{self.shown}".replace(" ", "-")


def trials(what):
    """One thing changed at a time."""
    largest = TWENTY_SEVEN if room() > 120 else TWENTY_SEVEN + IN_4_BITS
    return {
        "quick": lambda: [*(Trial(SMALLEST, method, calls=40) for method in METHODS), Trial(SMALLEST, "nearest", calls=40)],
        "sizes": lambda: [Trial(base) for base in (FOUR, NINE, largest)],
        "methods": lambda: [Trial(FOUR, method) for method in METHODS],
        "rates": lambda: [Trial(base, calls=70, rate=rate, shown=shown) for base in (FOUR, NINE) for rate in (RATE, 5e-4) for shown in (SHOWN, 8)],
        "calls": lambda: [Trial(FOUR, method, calls=calls) for calls in (35, 70, 140, 280, 560) for method in ("sft", *WAYS) if method != "alone"],
    }[what]()


def run(trial, person, zone, card):
    """What it had right of one person's held-out calls, before and after, or why there is no such number."""
    out, began = FOLDER / f"{trial.name}-{person.stem}", time.monotonic()
    newest = [] if zone else ["--newest", str(HELD)]
    with open(f"{out}.log", "w") as log:

        def script(file, *arguments, stdin=None):
            asked = [sys.executable, HERE / file, *arguments, "--zone", zone or "UTC", *newest]
            env = {**inside(FOLDER), "CUDA_VISIBLE_DEVICES": str(card)}
            with subprocess.Popen(asked, env=env, stdin=stdin, stdout=subprocess.PIPE, stderr=log, text=True) as child:
                RUNNING.add(child)
                try:
                    told, _ = child.communicate(timeout=MINUTES * 60 - (time.monotonic() - began))
                finally:
                    child.kill()
                    RUNNING.discard(child)
            if child.returncode:
                raise subprocess.CalledProcessError(child.returncode, file)
            return told.splitlines()[-1:]

        try:
            if trial.method in WAYS:
                with open(person, "rb") as decisions:
                    [told] = script("recall.py", "--here", "--base", trial.base, "--way", "alone", "--way", trial.method, "--json", stdin=decisions)
                before, after, about = WAYS["alone"], WAYS[trial.method], {"minutes": (time.monotonic() - began) / 60, "gb": 0}
            else:
                script("train.py", person, "--base", trial.base, "--method", trial.method, "--rate", str(trial.rate), "--shown", str(trial.shown), "--out", out)
                [told] = script("score.py", person, "--adapter", out, "--before", "--json")
                before, after, about = f"{out} before", str(out), json.loads((out / "trained.json").read_text())
        except subprocess.TimeoutExpired:
            return {"failed": f"not done in {MINUTES} minutes"}
        except subprocess.CalledProcessError as error:
            log.flush()
            last = "".join([line for line in Path(log.name).read_text().splitlines() if line.strip()][-1:])
            # Of a person's own, the name of the error alone: the rest may hold their words, and its log is not kept.
            return {"failed": f"{error.cmd}: " + (last.split(":")[0][:60] if zone else f"{last[:90]} ({log.name})")}
    marks = json.loads(told)["marks"]
    result = {"before": marks.pop(before), "after": marks.pop(after), "without": marks, "minutes": about["minutes"], "gb": about["gb"]}
    print(f"{out.name}: {result['before'].count('1')} -> {result['after'].count('1')} of {len(result['after'])}, {result['minutes']:.1f} minutes", file=sys.stderr, flush=True)
    return result


def logs(tried, theirs):
    """For each trial the decisions it learns from: those of three people who do not exist, or a person's own as they stood
    before their newest fifth, and before that, and before that."""
    if theirs:
        whole = FOLDER / "decisions.jsonl"
        with open(whole, "wb") as copy:
            shutil.copyfileobj(theirs, copy)
        lines, paths = whole.read_text(encoding="utf-8").splitlines(), []
        for number, (older, newest) in enumerate(moments(read(whole)[0]), 1):
            ids = {question.id for question in older + newest}
            paths.append(FOLDER / f"earlier{number}.jsonl")
            paths[-1].write_text("".join(line + "\n" for line in lines if is_of(line, ids)), encoding="utf-8")
        return {trial: paths for trial in tried}
    # Whatever the number of calls, the held-out ones are the same.
    most = max(trial.calls for trial in tried)
    for calls in {trial.calls for trial in tried}:
        for number in range(1, PEOPLE + 1):
            made_up.write(FOLDER / f"person{number}-{calls}.jsonl", most + HELD, number, skip=most - calls, own=True, against=0.25, newest=HELD)
    return {trial: [FOLDER / f"person{number}-{trial.calls}.jsonl" for number in range(1, PEOPLE + 1)] for trial in tried}


def is_of(line, ids):
    try:
        return json.loads(line)["id"] in ids
    except (ValueError, KeyError, TypeError):
        return False


def sweep(what, zone=None, theirs=None):
    os.umask(0o077)
    tried = trials(what)
    with alone():
        shutil.rmtree(FOLDER, ignore_errors=True)
        FOLDER.mkdir(parents=True)
        try:
            learned, began = logs(tried, theirs), time.monotonic()
            for base in dict.fromkeys(trial.base for trial in tried):
                fetch(base)
            print(f"the models are here after {(time.monotonic() - began) / 60:.0f} minutes", file=sys.stderr, flush=True)

            began, results, free = time.monotonic(), {}, Queue()
            for card in range(CARDS):
                free.put(card)

            def one(trial, person):
                card = free.get()
                try:
                    late = (time.monotonic() - began) / 60 > ALL_MINUTES
                    results[trial, person] = {"failed": "no time left"} if late else run(trial, person, zone, card)
                finally:
                    free.put(card)

            pool = ThreadPoolExecutor(max_workers=CARDS)
            try:
                for ended in as_completed([pool.submit(one, trial, person) for trial in tried for person in learned[trial]]):
                    ended.result()
            finally:
                pool.shutdown(wait=False, cancel_futures=True)
                for child in list(RUNNING):
                    child.kill()
                pool.shutdown()
            return {trial: [results[trial, person] for person in learned[trial]] for trial in tried}
        finally:
            if theirs:
                signal.signal(signal.SIGTERM, signal.SIG_IGN)
                shutil.rmtree(FOLDER, ignore_errors=True)


def table(results, each):
    """A line for each way, over all the people. `each`: which calls it had right too, to hold it against another table."""
    lines = [f"{'':<22}{'':<9}{'calls':<7}{'rate':<8}{'shown':<7}{'before':<12}{'after':<30}{'minutes':<9}{'GB':<4}only it right, to only {CHIEF}"]
    without, marks = {}, []
    for trial, people in results.items():
        done = [one for one in people if "failed" not in one]
        what = f"{trial.model:<22}{trial.method:<9}{'' if each else trial.calls:<7}"
        if done:
            before, after, chiefs = ("".join(found) for found in zip(*((one["before"], one["after"], one["without"][CHIEF]) for one in done)))
            how = f"{'':<15}" if trial.method in WAYS else f"{trial.rate:<8g}{trial.shown:<7}"
            minutes, gb = sum(one["minutes"] for one in done) / len(done), max(one["gb"] for one in done)
            share = f"{before.count('1')} of {len(before)}"
            lines.append(f"{what}{how}{share:<12}{said(after.count('1'), len(after)):<30}{minutes:<9.1f}{gb or '':<4}{beside(after, chiefs)}")
            marks.append(f"  {what}{after}")
            for name in done[0]["without"]:
                without.setdefault(name, "".join(one["without"][name] for one in done))
        lines += [f"{what}{len(people) - len(done)} of {len(people)} failed: {one['failed']}" for one in people if "failed" in one][:1]
    lines += ["", *(f"{name:<22}{said(mark.count('1'), len(mark))}" for name, mark in without.items())]
    if each:
        lines += ["which calls each had right, oldest first:", *marks, *(f"  {name:<38}{mark}" for name, mark in without.items())]
    return "\n".join(lines)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Compare the ways to have a person's call.")
    parser.add_argument("what", choices=["quick", "sizes", "methods", "rates", "calls"])
    parser.add_argument("--zone", help="where the person lives, whose decisions come in on standard input: for sizes")
    given = parser.parse_args()
    if given.zone and given.what != "sizes":
        parser.error("a person's own calls are too few to tell anything but sizes apart")
    if device() == "cpu":
        raise SystemExit("PyTorch finds no GPU here that it can use")
    signal.signal(signal.SIGTERM, stop("stopped"))
    print(table(sweep(given.what, given.zone, sys.stdin.buffer if given.zone else None), bool(given.zone)))

"""Which model, and which method? Each learns from the same decisions and is asked for the same held-out calls, on every
card there is at once. It ends by itself, with one table.

    sweep.py --quick                                        does it all work here: the smallest model, one person, minutes
    sweep.py                                                on three people who do not exist
    sweep.py --zone Asia/Ho_Chi_Minh < decisions.jsonl      on a person's own, as they were at three earlier moments

Their newest fifth has no part in it: nightly.py judges by that, and what is chosen here must not be chosen by it.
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
from pathlib import Path
from queue import Queue

os.environ["HF_HUB_OFFLINE"] = "0"  # to fetch the models; what trains is offline, as ever

import torch

CARDS = max(1, torch.cuda.device_count())  # before model.py, which lets a run see one

import made_up
from dataset import read, split
from model import FOUR, HERE, IN_4_BITS, NINE, SMALLEST, TWENTY_SEVEN, device, fetch, room
from nightly import alone, inside, stop
from score import said
from train import METHODS

FOLDER = HERE / "home" / "sweep"
# Of one run, and of them all: what has not begun by then is left out, and the table says so.
MINUTES, ALL_MINUTES = 30, 120
RUNNING = set()


def candidates(quick, theirs):
    """One thing changed at a time: the size with one method, and the method with one size. Made-up people are as many as
    it takes to tell methods apart, but their habits are plain to any size; a person's own calls are few, and tell sizes."""
    if quick:
        return [(SMALLEST, method) for method in METHODS]
    largest = TWENTY_SEVEN if room() > 120 else TWENTY_SEVEN + IN_4_BITS
    sizes = [(base, "sft") for base in (FOUR, NINE, largest)]
    return sizes if theirs else sizes + [(FOUR, method) for method in METHODS if method != "sft"]


def run(base, method, person, zone, card):
    """One of them learns from one log: what it had right before and after, or why there is no such number."""
    name = f"{base.split('/')[1].split('@')[0]}{IN_4_BITS if base.endswith(IN_4_BITS) else ''}-{method}-{person.stem}"
    out, began = FOLDER / name, time.monotonic()
    with open(FOLDER / f"{name}.log", "w") as log:

        def script(file, *arguments):
            asked = [sys.executable, HERE / file, person, "--zone", zone or "UTC", *arguments]
            with subprocess.Popen(asked, env={**inside(FOLDER), "CUDA_VISIBLE_DEVICES": str(card)}, stdout=subprocess.PIPE, stderr=log, text=True) as child:
                RUNNING.add(child)
                try:
                    told, _ = child.communicate(timeout=MINUTES * 60 - (time.monotonic() - began))
                finally:
                    child.kill()
                    RUNNING.discard(child)
            if child.returncode:
                raise subprocess.CalledProcessError(child.returncode, file)
            return told

        try:
            script("train.py", "--base", base, "--method", method, "--out", out)
            told = json.loads(script("score.py", "--adapter", out, "--before", "--json").splitlines()[-1])
        except subprocess.TimeoutExpired:
            return {"failed": f"not done in {MINUTES} minutes"}
        except subprocess.CalledProcessError as error:
            log.flush()
            last = "".join([line for line in Path(log.name).read_text().splitlines() if line.strip()][-1:])
            # Of a person's own, the name of the error alone: the rest may hold their words, and its log is not kept.
            return {"failed": f"{error.cmd}: " + (last.split(":")[0][:60] if zone else f"{last[:90]} ({log.name})")}
    about = json.loads((out / "trained.json").read_text())
    right = told["right"]
    print(f"{name}: {right[f'{out} before']} -> {right[str(out)]} of {told['held']}, {about['minutes']} minutes", file=sys.stderr, flush=True)
    return {"held": told["held"], "before": right.pop(f"{out} before"), "after": right.pop(str(out)), "without": right, **about}


def logs(quick, theirs):
    """The decisions to learn from: made up, or theirs as the log stood before its newest fifth, and twice more before that."""
    paths = [FOLDER / f"{'earlier' if theirs else 'person'}{number}.jsonl" for number in range(1, 2 if quick else 4)]
    if not theirs:
        for number, path in enumerate(paths, 1):
            made_up.write(path, seed=number)
        return paths
    whole = FOLDER / "decisions.jsonl"
    with open(whole, "wb") as copy:
        shutil.copyfileobj(theirs, copy)
    questions, lines = read(whole)[0], whole.read_text(encoding="utf-8").splitlines()
    for path in paths:
        questions, _ = split(questions)
        ids = {question.id for question in questions}
        path.write_text("".join(line + "\n" for line in lines if line.strip() and is_of(line, ids)), encoding="utf-8")
    return paths


def is_of(line, ids):
    try:
        return json.loads(line)["id"] in ids
    except (ValueError, KeyError, TypeError):
        return False


def sweep(quick=False, zone=None, theirs=None):
    os.umask(0o077)
    tried = candidates(quick, theirs)
    with alone():
        shutil.rmtree(FOLDER, ignore_errors=True)
        FOLDER.mkdir(parents=True)
        try:
            people, began = logs(quick, theirs), time.monotonic()
            for base in dict.fromkeys(base for base, _ in tried):
                fetch(base)
            print(f"the models are here after {(time.monotonic() - began) / 60:.0f} minutes", file=sys.stderr, flush=True)

            began, results, free = time.monotonic(), {}, Queue()
            for card in range(CARDS):
                free.put(card)

            def one(base, method, person):
                card = free.get()
                try:
                    late = (time.monotonic() - began) / 60 > ALL_MINUTES
                    results[base, method, person] = {"failed": "no time left"} if late else run(base, method, person, zone, card)
                finally:
                    free.put(card)

            pool = ThreadPoolExecutor(max_workers=CARDS)
            try:
                for ended in as_completed([pool.submit(one, base, method, person) for base, method in tried for person in people]):
                    ended.result()
            finally:
                pool.shutdown(wait=False, cancel_futures=True)
                for child in list(RUNNING):
                    child.kill()
                pool.shutdown()
            return tried, people, results
        finally:
            if theirs:
                signal.signal(signal.SIGTERM, signal.SIG_IGN)
                shutil.rmtree(FOLDER, ignore_errors=True)


def table(tried, people, results):
    lines = [f"{'':<22}{'method':<8}{'before':<12}{'after':<30}{'minutes':<9}GB"]
    without = {}
    for base, method in tried:
        done = [results[base, method, person] for person in people if "failed" not in results[base, method, person]]
        name = base.split("/")[1].split("@")[0] + (", 4 bits" if base.endswith(IN_4_BITS) else "")
        if done:
            held = sum(one["held"] for one in done)
            before, after = (sum(one[when] for one in done) for when in ("before", "after"))
            minutes = sum(one["minutes"] for one in done) / len(done)
            lines.append(f"{name:<22}{method:<8}{f'{before} of {held}':<12}{said(after, held):<30}{minutes:<9.1f}{max(one['gb'] for one in done)}")
            without = without or {what: said(sum(one["without"][what] for one in done), held) for what in done[0]["without"]}
        for person in people:
            if "failed" in results[base, method, person]:
                lines.append(f"{name:<22}{method:<8}{person.stem} failed: {results[base, method, person]['failed']}")
    return "\n".join([*lines, "", *(f"{what:<42}{share}" for what, share in without.items())])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Compare models and methods.")
    parser.add_argument("--quick", action="store_true", help="the smallest model and one person who does not exist")
    parser.add_argument("--zone", help="where the person lives, whose decisions come in on standard input")
    given = parser.parse_args()
    if device() == "cpu":
        raise SystemExit("PyTorch finds no GPU here that it can use")
    signal.signal(signal.SIGTERM, stop("stopped"))
    print(table(*sweep(given.quick, given.zone, sys.stdin.buffer if given.zone else None)))

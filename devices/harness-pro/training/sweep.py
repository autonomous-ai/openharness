"""Which model, and which method? Each learns from the same people who do not exist and is asked for the same held-out
calls, on every card there is at once. It ends by itself, with one table.

    sweep.py --quick      does it all work here: the smallest model, one person, minutes
    sweep.py
"""

import argparse
import json
import os
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from queue import Queue

os.environ["HF_HUB_OFFLINE"] = "0"  # to fetch the models; what trains is offline, as ever

import torch

CARDS = max(1, torch.cuda.device_count())  # before model.py, which lets a run see one

import made_up
from model import FOUR, HERE, IN_4_BITS, NINE, SMALLEST, TWENTY_SEVEN, device, fetch, room
from score import said
from train import METHODS

FOLDER = HERE / "home" / "sweep"
# Of one run, and of them all: what has not begun by then is left out, and the table says so.
MINUTES, ALL_MINUTES = 30, 120


def candidates(quick):
    """One thing changed at a time: the size with one method, and the method with one size."""
    if quick:
        return [(SMALLEST, method) for method in METHODS]
    largest = TWENTY_SEVEN if room() > 120 else TWENTY_SEVEN + IN_4_BITS
    return [(base, "sft") for base in (FOUR, NINE, largest)] + [(FOUR, method) for method in METHODS if method != "sft"]


def run(base, method, person, card):
    """One of them learns from one person: what it had right before and after, or why there is no such number."""
    name = f"{base.split('/')[1].split('@')[0]}{IN_4_BITS if base.endswith(IN_4_BITS) else ''}-{method}-{person.stem}"
    out, began = FOLDER / name, time.monotonic()
    env = {**os.environ, "HF_HUB_OFFLINE": "1", "TOKENIZERS_PARALLELISM": "false", "CUDA_VISIBLE_DEVICES": str(card)}
    with open(FOLDER / f"{name}.log", "w") as log:

        def script(file, *arguments):
            left = MINUTES * 60 - (time.monotonic() - began)
            return subprocess.run([sys.executable, HERE / file, person, "--zone", "UTC", *arguments], env=env, stdout=subprocess.PIPE, stderr=log, text=True, timeout=left, check=True).stdout

        try:
            script("train.py", "--base", base, "--method", method, "--out", out)
            told = json.loads(script("score.py", "--adapter", out, "--before", "--json").splitlines()[-1])
        except subprocess.TimeoutExpired:
            return {"failed": f"not done in {MINUTES} minutes"}
        except subprocess.CalledProcessError:
            log.flush()
            last = [line for line in Path(log.name).read_text().splitlines() if line.strip()][-1:]
            return {"failed": f"{' '.join(last)[:90]} ({log.name})"}
    about = json.loads((out / "trained.json").read_text())
    right = told["right"]
    print(f"{name}: {right[f'{out} before']} -> {right[str(out)]} of {told['held']}, {about['minutes']} minutes", file=sys.stderr, flush=True)
    return {"held": told["held"], "before": right.pop(f"{out} before"), "after": right.pop(str(out)), "without": right, **about}


def sweep(quick):
    FOLDER.mkdir(parents=True, exist_ok=True)
    began, tried = time.monotonic(), candidates(quick)
    people = [FOLDER / f"person{number}.jsonl" for number in range(1, 2 if quick else 4)]
    for number, person in enumerate(people, 1):
        made_up.write(person, seed=number)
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
            results[base, method, person] = {"failed": "no time left"} if late else run(base, method, person, card)
        finally:
            free.put(card)

    with ThreadPoolExecutor(max_workers=CARDS) as pool:
        for ended in [pool.submit(one, base, method, person) for base, method in tried for person in people]:
            ended.result()
    return tried, people, results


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
    parser = argparse.ArgumentParser(description="Compare models and methods on made-up decisions.")
    parser.add_argument("--quick", action="store_true", help="the smallest model and one person: does it work here")
    given = parser.parse_args()
    if device() == "cpu":
        raise SystemExit("PyTorch finds no GPU here that it can use")
    print(table(*sweep(given.quick)))

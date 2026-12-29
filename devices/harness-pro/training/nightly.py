"""One person's night: learn from their decisions, and use what was learned only where it is right more often.

    nightly.py people/dee --zone Asia/Ho_Chi_Minh < decisions.jsonl

The folder is that person's alone. It keeps `adapter`, the one in use, and `runs.jsonl`, a line for each run. The
decisions come in by standard input: the run works on its own copy, which is gone when it ends, however it ends.
"""

import argparse
import fcntl
import hashlib
import json
import os
import shutil
import signal
import subprocess
import sys
import time
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

from dataset import read, split
from score import ENOUGH

HERE = Path(__file__).parent
MINUTES = 180
FREE_GB = 5


class Stopped(Exception):
    """Why a run ended before its end."""


def stop(why):
    def stopped(*_):
        raise Stopped(why)
    return stopped


@contextmanager
def alone():
    """One at a time on this computer, whoever it is for: the next one waits its turn."""
    with open(HERE / ".lock", "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        yield


def inside(work):
    """What a script is started with: no way out to the network, and nowhere to write but `work`."""
    return {**os.environ, "TMPDIR": str(work), "HF_DATASETS_CACHE": str(work), "HF_HUB_OFFLINE": "1", "TOKENIZERS_PARALLELISM": "false"}


def script(name, *arguments, work):
    """Runs one of the scripts beside this one."""
    with subprocess.Popen(
        [sys.executable, HERE / name, *map(str, arguments)],
        stdout=subprocess.PIPE,
        text=True,
        start_new_session=True,
        env=inside(work),
    ) as child:
        try:
            out, _ = child.communicate()
        except BaseException:
            os.killpg(child.pid, signal.SIGKILL)
            raise
    if child.returncode:
        raise Stopped(f"{name} failed")
    return out


def last(runs):
    lines = runs.read_text().splitlines() if runs.exists() else []
    return json.loads(lines[-1]) if lines else {}


def use(new, folder):
    """The new adapter in place of the one in use: at every moment `adapter` is one of the two, whole."""
    kept = folder / f"adapter-{datetime.now(timezone.utc):%Y%m%dT%H%M%S%f}"
    new.rename(kept)
    link = folder / "work" / "link"
    link.symlink_to(kept.name)
    link.replace(folder / "adapter")
    for old in folder.glob("adapter-*"):
        if old != kept:
            shutil.rmtree(old)


def learn(folder, zone, base, run=script):
    """What was done, and its numbers."""
    work, adapter = folder / "work", folder / "adapter"
    decisions = work / "decisions.jsonl"
    questions, _ = read(decisions)
    train, held = split(questions)
    did = {"answered": len(questions), "trained": len(train), "held": len(held)}
    if len(held) < ENOUGH:
        return {"did": f"not enough yet, {len(held)} of {ENOUGH} held out", **did}
    did["of"] = hashlib.sha256(json.dumps([base, [(question.id, question.call) for question in questions]]).encode()).hexdigest()[:16]
    if last(folder / "runs.jsonl").get("of") == did["of"]:
        return {"did": "nothing new", **did}
    if shutil.disk_usage(folder).free < FREE_GB * 1e9:
        raise Stopped(f"less than {FREE_GB} GB free")

    new = work / "new"
    options = ["--base", base] if base else []
    run("train.py", decisions, "--zone", zone, "--out", new, *options, work=work)
    adapters = [new, *([adapter] if adapter.exists() else [])]
    scored = json.loads(run("score.py", decisions, "--zone", zone, "--json", *(part for one in adapters for part in ("--adapter", one)), work=work).splitlines()[-1])
    right = {"new": scored["right"].pop(str(new)), "in use": scored["right"].pop(str(adapter), None), **scored["right"]}
    did |= {"held": scored["held"], "right": right}
    if scored["held"] >= ENOUGH and right["new"] > max(count for name, count in right.items() if name != "new" and count is not None):
        use(new, folder)
        return {"did": "the new one is in use", **did}
    return {"did": "nothing changed: the new one is not right more often", **did}


def night(folder, zone, base=None, decisions=sys.stdin.buffer, minutes=MINUTES, run=script):
    os.umask(0o077)
    folder.mkdir(parents=True, exist_ok=True)
    folder.chmod(0o700)
    began, work, failed = time.monotonic(), folder / "work", False
    signal.signal(signal.SIGTERM, stop("stopped"))
    signal.signal(signal.SIGALRM, stop(f"out of time, after {minutes} minutes"))
    signal.setitimer(signal.ITIMER_REAL, minutes * 60)
    try:
        with alone():
            try:
                # A run that lost its power could not clean up after itself.
                shutil.rmtree(work, ignore_errors=True)
                work.mkdir()
                with open(work / "decisions.jsonl", "wb") as copy:
                    shutil.copyfileobj(decisions, copy)
                did = learn(folder, zone, base, run)
            finally:
                # Nothing may cut this short: it is what removes their words.
                signal.setitimer(signal.ITIMER_REAL, 0)
                signal.signal(signal.SIGTERM, signal.SIG_IGN)
                shutil.rmtree(work, ignore_errors=True)
    except (Stopped, KeyboardInterrupt) as why:
        did, failed = {"did": f"nothing changed: {why or 'stopped'}"}, True
    except Exception as error:
        # Its name and place alone: its message may hold a person's words.
        at = error.__traceback__
        while at.tb_next:
            at = at.tb_next
        did, failed = {"did": f"nothing changed: {type(error).__name__} at {Path(at.tb_frame.f_code.co_filename).name}:{at.tb_lineno}"}, True
    line = json.dumps({"at": f"{datetime.now(timezone.utc):%Y-%m-%dT%H:%M:%SZ}", **did, "minutes": round((time.monotonic() - began) / 60, 1)})
    with open(folder / "runs.jsonl", "a") as runs:
        runs.write(line + "\n")
    print(line)
    return 1 if failed else 0


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Learn from one person's decisions, given on standard input.")
    parser.add_argument("folder", type=Path, help="the person's own, such as people/dee")
    parser.add_argument("--zone", required=True, help="where the person lives, such as Asia/Ho_Chi_Minh")
    parser.add_argument("--base", help="another model than this computer's own")
    given = parser.parse_args()
    sys.exit(night(given.folder.resolve(), given.zone, given.base))

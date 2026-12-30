"""A person's own model, taught and asked over HTTP.

    serve.py [--port 51840] [--address 127.0.0.1] [--people people]

    PUT  /v1/calls              {"zone": "Asia/Tokyo", "calls": [all they decided]}: a night of theirs begins (nightly.py)
    GET  /v1/state              whether it learns, whether a model of theirs is in use, and how often that had their call
    POST /v1/chat/completions   a question with its options, and how likely each letter is to be their answer

A key opens one person's model and nothing else. Nobody hands them out: Chief makes theirs of a key they have
(cli/src/chief/decide/trainer.ts), and who comes with a new one and their calls is somebody new. One base stays on the card,
and on it each person's adapter answers, where their last night says that trained is used. Another card learns, one person
after the other. What they sent is gone once that is over, and what is asked is neither kept nor logged.
"""

import argparse
import contextlib
import hashlib
import hmac
import json
import os
import queue
import re
import shutil
import subprocess
import sys
import threading
from concurrent.futures import Future
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from string import ascii_uppercase
from zoneinfo import ZoneInfo

from dataset import understood
from score import RECALLED

HERE = Path(__file__).parent
PORT = 51840
KEY = re.compile(r"[A-Za-z0-9_-]{43}")
# Chief asks a question once for each order of its options: what comes within this many seconds is read together.
TOGETHER = 0.01
AT_ONCE = 12
MOST_BYTES = 200_000
# Some 6,000 calls.
MOST_SENT = 10_000_000
# An adapter is 160 MB on the disk, and one that is asked for as much on the card.
MOST_PEOPLE = 100
PATIENCE = 30
# The first question to an adapter takes longer than Chief waits for an answer: it is asked before Chief does.
FIRST = [{"role": "user", "content": "A or B?"}]


def runs_of(folder):
    runs = folder / "runs.jsonl"
    return [json.loads(line) for line in runs.read_text().splitlines()] if runs.exists() else []


def adapter_of(folder):
    """The adapter that is used for this person, or none: before the first night that trained was better, or after one that was not."""
    runs, adapter = runs_of(folder), folder / "adapter"
    return adapter.resolve() if runs and runs[-1].get("used") == "trained" and adapter.exists() else None


def night_of(folder, field):
    """The last night that has this: `right`, where the two ways were held against each other, or `answered`, where their calls could be read."""
    return next((run for run in reversed(runs_of(folder)) if field in run), {})


def is_learning(folder):
    return any((folder / name).exists() for name in ("sent.json", "now.json"))


def state_of(folder):
    """What it last learned from and when, by which Chief knows whether a night is due (cli/src/chief/decide/trainer.ts), and how often it had their call. `failed`: the last night
    learned nothing, and is not to be begun again before the next one."""
    # First: a night that ends while this is read is one that goes on, and not one that nobody heard of.
    learning = is_learning(folder)
    runs, read, run = runs_of(folder), night_of(folder, "answered"), night_of(folder, "right")
    last = {"at": runs[-1].get("at"), "calls": read.get("answered", 0), "newest": read.get("newest"), **({} if "answered" in runs[-1] else {"failed": True})} if runs else {}
    numbers = {"right": run["right"]["trained"], "of": run["held"], "recalled": run["right"][RECALLED], "alone": run.get("alone")} if run else {}
    return {"ready": adapter_of(folder) is not None, "learning": learning, **last, **numbers}


def told_in(sent):
    """What they sent, or None where there is no call in it to learn from, or no day and hour of theirs."""
    with contextlib.suppress(ValueError, KeyError, TypeError, OSError):
        told = json.loads(sent)
        ZoneInfo(told["zone"])
        if isinstance(told["calls"], list) and understood("\n".join(map(json.dumps, told["calls"])))[0]:
            return {"zone": told["zone"], "calls": told["calls"]}
    return None


class People:
    """Who may ask: by their key, and nothing else tells whose model answers."""

    def __init__(self, folder):
        self.folder = folder

    def folders(self):
        return [folder for folder in sorted(self.folder.iterdir()) if folder.is_dir()] if self.folder.exists() else []

    def whose(self, key):
        found = None
        for folder in self.folders() if KEY.fullmatch(key) else []:
            # All are looked at, so that the time it takes says nothing.
            if (folder / "key").exists() and hmac.compare_digest((folder / "key").read_bytes().strip(), key.encode()):
                found = folder
        return found

    def welcome(self, key):
        """Somebody new, in a folder whose name says nothing of them or of their key. None where there is no room."""
        if len(self.folders()) >= MOST_PEOPLE:
            return None
        folder = self.folder / hashlib.sha256(key.encode()).hexdigest()[:16]
        folder.mkdir(mode=0o700, exist_ok=True)
        (folder / "key").touch(mode=0o600)
        (folder / "key").write_text(key + "\n")
        return folder

    def adapters(self):
        """All that are used now."""
        return [adapter for adapter in map(adapter_of, self.folders()) if adapter]


class Reader(threading.Thread):
    """Reads one after the other what all ask, those of one person together. `read(adapter, asked)` gives the log chance of each letter for each."""

    def __init__(self, read):
        super().__init__(daemon=True)
        self.read, self.asked = read, queue.Queue(maxsize=200)

    def ask(self, adapter, messages):
        answer = Future()
        self.asked.put_nowait((adapter, messages, answer))
        return answer.result(timeout=PATIENCE)

    def run(self):
        later = []
        while True:
            some = [later.pop(0) if later else self.asked.get()]
            try:
                while len(some) + len(later) < AT_ONCE:
                    one = self.asked.get(timeout=TOGETHER)
                    (some if one[0] == some[0][0] else later).append(one)
            except queue.Empty:
                pass
            try:
                for (_, _, answer), letters in zip(some, self.read(some[0][0], [messages for _, messages, _ in some])):
                    answer.set_result(letters)
            except Exception as error:
                for _, _, answer in some:
                    if not answer.done():
                        answer.set_exception(error)


def night(folder, zone, lines):
    """nightly.py, on the second card where there is one: the first one answers meanwhile. It says one line, with none of their words."""
    cards = subprocess.run(["nvidia-smi", "-L"], capture_output=True, text=True).stdout.count("\n") if shutil.which("nvidia-smi") else 0
    env = {**os.environ, **({"CUDA_VISIBLE_DEVICES": "1"} if cards > 1 else {})}
    done = subprocess.run([sys.executable, HERE / "nightly.py", folder, "--zone", zone], input=lines, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, env=env)
    return f"{folder.name}: {done.stdout.strip()}"


class Learner(threading.Thread):
    """Learns from what people sent, one after the other. That lies there until it is done, also over a restart, and no longer."""

    def __init__(self, people, reader, night=night):
        super().__init__(daemon=True)
        self.people, self.reader, self.night, self.due = people, reader, night, threading.Event()
        self.due.set()

    def teach(self, folder, told):
        new = folder / "sent.new"
        new.write_text(json.dumps(told))
        new.replace(folder / "sent.json")
        self.due.set()

    def run(self):
        while self.due.wait():
            self.due.clear()
            try:
                folders = self.people.folders()
            except OSError as error:
                print(f"nobody learns now, {type(error).__name__}", flush=True)
                continue
            for folder in folders:
                try:
                    if is_learning(folder):
                        self.learn(folder)
                except Exception as error:
                    # One whose folder cannot be written. All others learn on.
                    print(f"{folder.name}: nothing learned, {type(error).__name__}", flush=True)

    def learn(self, folder):
        sent, now = folder / "sent.json", folder / "now.json"
        # What comes from here on is learned next.
        if sent.exists():
            sent.replace(now)
        nights = len(runs_of(folder))
        try:
            told = json.loads(now.read_text())
            print(self.night(folder, told["zone"], "".join(json.dumps(call) + "\n" for call in told["calls"])), flush=True)
            if adapter := adapter_of(folder):
                with contextlib.suppress(Exception):
                    self.reader.ask(adapter, FIRST)
        except Exception as error:
            # Its name alone: its message may hold their words.
            print(f"{folder.name}: nothing learned, {type(error).__name__}", flush=True)
        finally:
            try:
                if len(runs_of(folder)) == nights:
                    # It was killed, or never began. Without a line nothing says that there was one, and Chief sends it all again at once.
                    with open(folder / "runs.jsonl", "a") as runs:
                        runs.write(json.dumps({"at": f"{datetime.now(timezone.utc):%Y-%m-%dT%H:%M:%SZ}", "did": "nothing changed, it left no word", "used": night_of(folder, "used").get("used", RECALLED)}) + "\n")
            finally:
                now.unlink(missing_ok=True)


def handler(people, reader, learner):
    class Handler(BaseHTTPRequestHandler):
        timeout = PATIENCE

        def key(self):
            return (self.headers.get("Authorization") or "").removeprefix("Bearer ")

        def body(self, most):
            """What came with it, or None where that is nothing or too much."""
            size = self.headers.get("Content-Length") or "0"
            return self.rfile.read(int(size)) if size.isdecimal() and 0 < int(size) <= most else None

        def say(self, status, said):
            body = json.dumps(said).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            if self.path != "/v1/state":
                return self.say(404, {"error": "not here"})
            person = people.whose(self.key())
            self.say(200, state_of(person) if person else {"ready": False, "learning": False})

        def do_PUT(self):
            sent = self.body(MOST_SENT) if self.path == "/v1/calls" else None
            if not sent:
                return self.say(404, {"error": "not here"})
            if not KEY.fullmatch(self.key()):
                return self.say(401, {"error": "no such key"})
            told = told_in(sent)
            if not told:
                return self.say(400, {"error": "no calls"})
            person = people.whose(self.key()) or people.welcome(self.key())
            if not person:
                return self.say(507, {"error": "no room"})
            learner.teach(person, told)
            self.say(202, {**state_of(person), "learning": True})

        def do_POST(self):
            asked = self.body(MOST_BYTES) if self.path == "/v1/chat/completions" else None
            if not asked:
                return self.say(404, {"error": "not here"})
            person = people.whose(self.key())
            if not person:
                return self.say(401, {"error": "no such key"})
            adapter = adapter_of(person)
            if not adapter:
                return self.say(409, {"error": "no model is used for them"})
            try:
                messages = [{"role": str(one["role"]), "content": str(one["content"])} for one in json.loads(asked)["messages"]]
            except (ValueError, KeyError, TypeError):
                return self.say(400, {"error": "no messages"})
            try:
                letters = reader.ask(adapter, messages)
            except Exception as error:
                # Its name alone: its message may hold what was asked.
                print(f"not answered: {type(error).__name__}", flush=True)
                return self.say(503, {"error": "not now"})
            likely = sorted(({"token": letter, "logprob": round(chance, 4)} for letter, chance in zip(ascii_uppercase, letters)), key=lambda one: -one["logprob"])
            # From how sure on Chief may decide one like it alone, by the night that made this model.
            alone = (night_of(person, "right").get("alone") or {}).get("sure")
            self.say(200, {"object": "chat.completion", "model": "own", "alone": alone, "choices": [{"index": 0, "finish_reason": "length",
                "message": {"role": "assistant", "content": likely[0]["token"]}, "logprobs": {"content": [{**likely[0], "top_logprobs": likely}]}}]})

        def log_message(self, *_):
            pass

    return Handler


def on_the_card(base=None):
    """`read` for Reader: the base once, and an adapter when it is first asked for or has been trained anew."""
    from model import BASE, as_text, chances, load
    from peft import PeftModel

    base = base or BASE
    model, tokenizer = load(base)
    held = {"model": model, "names": {}}

    def read(adapter, asked):
        name = adapter.parent.name
        if held["names"].get(name) != adapter:
            trained_on = json.loads((adapter / "trained.json").read_text())["base"]
            if trained_on != base:
                raise ValueError("trained on another base")
            if not isinstance(held["model"], PeftModel):
                held["model"] = PeftModel.from_pretrained(held["model"], adapter, adapter_name=name).eval()
            else:
                # By what the card has, and not by what was read in: one that did not fit was gone here and stood there, or the other way about, and
                # that person was refused until the next start.
                held["names"].pop(name, None)
                if name in held["model"].peft_config:
                    held["model"].delete_adapter(name)
                held["model"].load_adapter(adapter, adapter_name=name)
            held["names"][name] = adapter
        held["model"].set_adapter(name)
        return chances(held["model"], tokenizer, [as_text(tokenizer, messages) for messages in asked])

    return read


def main():
    parser = argparse.ArgumentParser(description="Learn from each person's calls, and answer for each with their own model.")
    parser.add_argument("--port", type=int, default=PORT)
    parser.add_argument("--address", default="127.0.0.1", help="where it listens: another only behind a server that lets nobody in but Chief")
    parser.add_argument("--people", type=Path, default=HERE / "people")
    given = parser.parse_args()
    os.umask(0o077)
    given.people.mkdir(exist_ok=True)
    people, read = People(given.people.resolve()), on_the_card()
    for adapter in people.adapters():
        read(adapter, [FIRST])
    reader = Reader(read)
    learner = Learner(people, reader)
    server = ThreadingHTTPServer((given.address, given.port), handler(people, reader, learner))
    reader.start()
    learner.start()
    print(f"ready on {given.address}:{given.port}", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()

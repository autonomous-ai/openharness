"""A person's own model, asked over HTTP: a question with its options, and how likely each letter is to be their answer.

    serve.py [--port 51840] [--people people]

One base stays on the card. On it each person's adapter answers, where their last night says that trained is used
(nightly.py), and only to who has that person's key: people/<theirs>/key, which this makes, for its owner alone to read. It
listens on this computer alone: from elsewhere it is asked through ssh, or by a server that knows who asks. What is asked is
neither kept nor logged.
"""

import argparse
import hmac
import json
import queue
import secrets
import threading
from concurrent.futures import Future
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from string import ascii_uppercase

HERE = Path(__file__).parent
PORT = 51840
# Chief asks a question once for each order of its options: what comes within this many seconds is read together.
TOGETHER = 0.01
AT_ONCE = 12
MOST_BYTES = 200_000
PATIENCE = 30


def key_of(folder):
    key = folder / "key"
    if not key.exists():
        key.touch(mode=0o600)
        key.write_text(secrets.token_urlsafe(32) + "\n")
    return key.read_text().strip()


def adapter_of(folder):
    """The adapter that is used for this person, or none: before the first night that trained was better, or after one that was not."""
    runs, adapter = folder / "runs.jsonl", folder / "adapter"
    lines = runs.read_text().splitlines() if runs.exists() else []
    return adapter.resolve() if lines and json.loads(lines[-1]).get("used") == "trained" and adapter.exists() else None


class People:
    """Who may ask: by their key, and nothing else tells whose model answers."""

    def __init__(self, folder):
        self.folder = folder

    def folders(self):
        return [folder for folder in sorted(self.folder.iterdir()) if folder.is_dir()] if self.folder.exists() else []

    def whose(self, key):
        found = None
        for folder in self.folders():
            # All are looked at, so that the time it takes says nothing.
            if hmac.compare_digest(key_of(folder).encode(), key.encode()):
                found = folder
        return found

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


def handler(people, reader):
    class Handler(BaseHTTPRequestHandler):
        timeout = PATIENCE

        def say(self, status, said):
            body = json.dumps(said).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_POST(self):
            size = int(self.headers.get("Content-Length") or 0)
            if self.path != "/v1/chat/completions" or not 0 < size <= MOST_BYTES:
                return self.say(404, {"error": "not here"})
            asked = self.rfile.read(size)
            person = people.whose((self.headers.get("Authorization") or "").removeprefix("Bearer "))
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
            self.say(200, {"object": "chat.completion", "model": "own", "choices": [{"index": 0, "finish_reason": "length",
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
                if name in held["names"]:
                    held["model"].delete_adapter(name)
                held["model"].load_adapter(adapter, adapter_name=name)
            held["names"][name] = adapter
        held["model"].set_adapter(name)
        return chances(held["model"], tokenizer, [as_text(tokenizer, messages) for messages in asked])

    return read


def main():
    parser = argparse.ArgumentParser(description="Answer for each person with their own model.")
    parser.add_argument("--port", type=int, default=PORT)
    parser.add_argument("--people", type=Path, default=HERE / "people")
    given = parser.parse_args()
    people, read = People(given.people.resolve()), on_the_card()
    for adapter in people.adapters():
        # The first question to an adapter takes longer than Chief waits for an answer: it is asked here.
        read(adapter, [[{"role": "user", "content": "A or B?"}]])
    reader = Reader(read)
    reader.start()
    server = ThreadingHTTPServer(("127.0.0.1", given.port), handler(people, reader))
    print(f"ready on 127.0.0.1:{given.port}", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()

"""Each person's own model, taught and asked over a line that this server opens.

    serve.py gpu-1 [--backend https://harness-api.autonomous.ai]      as service.sh has it run: its key and its people are in servers/gpu-1

There can be any number of these servers: each has a name and a key of its own in the backend's CHIEF_DECIDE_SERVERS, and each person is on one of them.
Nothing listens here, so nobody can come in. It asks Harness's server for what people's Chiefs want, in requests that wait there until there is something
(backend/src/lib/decideServer.ts), and signs each with its key, which is on this machine alone. What comes names a person by an id made of the account that
signed in there, and no other person's model is opened by it:

    state    whether it learns, whether a model of theirs is in use, and how often that had their call
    calls    {"zone": "Asia/Tokyo", "knew": 2592, "calls": [all they decided]}: a night of theirs begins (nightly.py). `knew` is how many their Chief counts, and `state`
             says it back: by that it knows when there are half as many more, as some are set aside here
    pick     {"asked": [[{"role": "user", "content": "..."}], ...]}: a question, once for each order of its options, and how likely each letter is
    forget   their account is gone, and so is all that is here of them

One base stays on the first card, and on it each person's adapter answers, where their last night says that trained is used. Every other card learns, each for
one person at a time: one more card in the machine is one more that learns, from the next start on. Where there is one card alone it does both. What they sent
is gone once that is over, and what is asked is neither kept nor logged. Who is not heard of for thirty days is forgotten.

What anybody sends is as long as they like, so everything here is bounded: how much of it is read, how long the card is at one question, how long one waits for
it, and how long a night takes, by how many calls it learns from. Nobody's folder is another's trouble, however it looks.
"""

import argparse
import base64
import contextlib
import fcntl
import functools
import http.client
import json
import os
import re
import secrets
import shutil
import subprocess
import sys
import threading
import time
import zlib
from collections import OrderedDict
from datetime import datetime, timezone
from math import isfinite
from pathlib import Path
from string import ascii_uppercase
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo

from dataset import understood
from nightly import JUDGED, add_run, runs_of, used_in
from score import RECALLED

HERE = Path(__file__).parent
BACKEND = "https://harness-api.autonomous.ai"
WORK = "/api/chief/decide/work"
PERSON = re.compile(r"[0-9a-f]{32}")
# So many requests wait for work: what comes while one of them is at it finds another.
LINES = 4
# Harness's server lets one wait for 25 seconds.
PATIENCE = 40
# Where there is no line it is tried again after a second, then after twice as long each time.
LATEST = 60
# In GB, of a card that answers and learns.
FOR_BOTH = 40
# So many orders of one question are read at once.
AT_ONCE = 12
# As text: seven years of the most that anybody we know decides, some 25,000 calls, or a question with 26 options.
MOST = {"calls": 64_000_000, "pick": 10_000_000}
# One order of a question of Chief's is two messages, of 12,000 letters at most (cli/src/chief/decide/recall.ts).
IN_ONE, IN_ALL = 12_000, 60_000
# And of lines to learn from: one person's 2,590 decisions had 3,955.
MOST_LINES = 100_000
# So many parts as well, by the signs before each: 64 MB of what somebody decided have some 2 million. 21 million empty lists are 82 KB packed, and nobody was
# answered for the 4 seconds that they took to read (2026-12-31).
MOST_PARTS = 5_000_000
# Chief gives a question up after 5 seconds: what waited so long for the card is read for nobody.
CARD_WAIT = 5
# In minutes: a card learns for twenty hours a day, and the rest is for what goes wrong. Everybody counts with the last night that read their calls: one
# person's 2,460 had 28. Never with less than so many, as a first night is short and the later ones are not, nor with more than four times that, so that one
# person never takes a whole card's place. By heads, a hundred to a card, it was up to 47 hours a day (2026-12-30).
A_DAY, A_NIGHT = 1200, 30
# An adapter is 160 MB on the disk, a person has two, and while the next two are made these are there as well. So much of the disk stays free.
EACH, FREE = 700_000_000, 5_000_000_000
# As much of the card, one or two a person: those asked for last stay on it.
ON_THE_CARD = 12
GONE_AFTER = 30 * 24 * 3600
# Who sent something once, and nothing came of it, keeps no place for that long.
NOTHING_AFTER = 14 * 24 * 3600
# So often it is looked at who is gone, also where nobody sends anything.
LOOK = 3600
# The first question to an adapter takes longer than Chief waits for an answer: it is asked before Chief does.
FIRST = [{"role": "user", "content": "A or B?"}]


def adapter_of(folder):
    """The adapter that is used for this person, or none: before the first night that trained was better, or after one that was not."""
    adapter = folder / "adapter"
    return adapter.resolve() if used_in(folder) == "trained" and adapter.exists() else None


def models_of(folder):
    """What answers for this person, in the order it is read in: the one that was judged, where there is one, and then the one in use. None where nothing is used."""
    adapter = adapter_of(folder)
    return [one for one in (adapter / JUDGED, adapter) if one.exists()] if adapter else []


def name_of(adapter):
    """Whose it is, and whether it is the one that was judged. Not from when: the one before it would stay on the card."""
    return f"{adapter.parent.parent.name}-{JUDGED}" if adapter.name == JUDGED else adapter.parent.name


def night_of(folder, field):
    """The last night that has this: `right`, where the two ways were held against each other, or `answered`, where their calls could be read."""
    return next((run for run in reversed(runs_of(folder)) if field in run), {})


def waits_since(folder):
    """Since when what they sent lies here to be learned from, or None where nothing does."""
    # Twice the one: as a night begins it goes from the other to that name, and may do so in between.
    for name in ("now.json", "sent.json", "now.json"):
        with contextlib.suppress(OSError):
            return (folder / name).stat().st_mtime
    return None


def state_of(folder):
    """What it last learned from and when, by which Chief knows whether a night is due (cli/src/chief/decide/trainer.ts), and how often it had their call. `failed`: the last night
    learned nothing, and is not to be begun again before the next one. `since`: when what it learns from now came here."""
    # First: a night that ends while this is read is one that goes on, and not one that nobody heard of.
    since = waits_since(folder)
    runs, read, run = runs_of(folder), night_of(folder, "answered"), night_of(folder, "right")
    last = {"at": runs[-1].get("at"), "calls": read.get("answered", 0), "newest": read.get("newest"), **({"knew": read["knew"]} if "knew" in read else {}), **({} if "answered" in runs[-1] else {"failed": True})} if runs else {}
    numbers = {"right": run["right"]["trained"], "of": run["held"], "recalled": run["right"][RECALLED], "alone": run.get("alone")} if run else {}
    learning = {"learning": False} if since is None else {"learning": True, "since": f"{datetime.fromtimestamp(since, timezone.utc):%Y-%m-%dT%H:%M:%SZ}"}
    return {"ready": adapter_of(folder) is not None, **learning, **last, **numbers}


def told_in(sent):
    """What they sent, or None where there is no call in it to learn from, or no day and hour of theirs."""
    with contextlib.suppress(ValueError, KeyError, TypeError, OSError):
        ZoneInfo(sent["zone"])
        if isinstance(sent["calls"], list) and len(sent["calls"]) <= MOST_LINES and understood("\n".join(map(json.dumps, sent["calls"])))[0]:
            knew = sent.get("knew")
            return {"zone": sent["zone"], "calls": sent["calls"], "knew": knew if type(knew) is int and 0 <= knew < 10**9 else None}
    return None


def asked_in(sent):
    """The question in each order of its options, or None where that is no question, or longer than any."""
    with contextlib.suppress(ValueError, KeyError, TypeError):
        asked = [[{"role": str(one["role"]), "content": str(one["content"])} for one in messages] for messages in sent["asked"]]
        sizes = [sum(len(one["content"]) for one in messages) for messages in asked]
        if 0 < len(asked) <= len(ascii_uppercase) and all(0 < len(messages) <= 2 for messages in asked) and max(sizes) <= IN_ONE and sum(sizes) <= IN_ALL:
            return asked
    return None


def unpacked(body, most):
    """The JSON that their Chief packed, or None where there is none, or more than `most` of it, or more parts than anybody's have."""
    with contextlib.suppress(ValueError, TypeError, zlib.error):
        packed = zlib.decompressobj(16 + zlib.MAX_WBITS)
        text = packed.decompress(base64.b64decode(body), most)
        if packed.eof and sum(map(text.count, (b"[", b"{", b","))) <= MOST_PARTS:
            return json.loads(text)
    return None


class People:
    """Each in a folder that is called by their id. So many cards learn for them."""

    def __init__(self, folder, learning=1):
        self.folder, self.learning = folder, learning
        # What each one's nights take. Asked for with every request for work, so no folder is read for it.
        self.takes = {}
        for one in self.folders():
            self.count(one.name)

    def folders(self):
        return [folder for folder in sorted(self.folder.iterdir()) if folder.is_dir() and PERSON.fullmatch(folder.name)] if self.folder.exists() else []

    def of(self, person):
        """Theirs, or None where nothing of them is here."""
        folder = self.folder / person
        if not folder.is_dir():
            return None
        (folder / "seen").touch()
        return folder

    def count(self, person):
        """Anew after each night of theirs, and as they come or go."""
        if not (self.folder / person).is_dir():
            self.takes.pop(person, None)
            return
        with contextlib.suppress(OSError):
            # One that failed says nothing of how long theirs take, nor one that had nothing to learn and was over at once.
            took = [run.get("minutes") for run in runs_of(self.folder / person) if "answered" in run]
            last = next((minutes for minutes in reversed(took) if isinstance(minutes, (int, float)) and minutes >= 1), A_NIGHT)
            self.takes[person] = min(max(last, A_NIGHT), 4 * A_NIGHT)
            return
        self.takes[person] = A_NIGHT

    def room(self):
        """For how many more: Harness's server sends new people to whichever has the most."""
        return max(0, min(int(A_DAY * self.learning - sum(self.takes.values())) // A_NIGHT, (shutil.disk_usage(self.folder).free - FREE) // EACH))

    def welcome(self, person):
        """Theirs, made where there is none. None where there is no room."""
        if not (folder := self.of(person)) and self.room():
            (self.folder / person).mkdir(mode=0o700)
            folder = self.of(person)
            self.count(person)
        return folder

    def forget(self, person, but=None):
        """All of theirs goes, or all but that file."""
        folder = self.folder / person
        if folder.is_dir():
            # Out of the way in one step: a night may be on, and still write (Learner.learn).
            gone = folder.replace(self.folder / f"gone-{secrets.token_hex(8)}")
            if but and (gone / but).exists():
                folder.mkdir(mode=0o700, exist_ok=True)
                (gone / but).replace(folder / but)
                (folder / "seen").touch()
            self.count(person)
            shutil.rmtree(gone, ignore_errors=True)

    def sweep(self, now):
        for folder in self.folders():
            changed = folder.stat().st_mtime
            heard = (folder / "seen").stat().st_mtime if (folder / "seen").exists() else changed
            # Their Chief asks every night how it stands, also where nothing ever came of what they sent.
            if now - heard > GONE_AFTER or now - changed > NOTHING_AFTER and "answered" not in night_of(folder, "answered") and not waits_since(folder):
                self.forget(folder.name)
        for gone in self.folder.glob("gone-*"):
            shutil.rmtree(gone, ignore_errors=True)

    def tidy(self):
        """At a start no night is on: what one left that was cut off is their words, and is removed. It waits again as others do, once: where it is that night that
        brings this server down, it would do so without end."""
        for folder in self.folders():
            try:
                shutil.rmtree(folder / "work", ignore_errors=True)
                for new in folder.glob("*.new"):
                    new.unlink()
                now, sent, cut = folder / "now.json", folder / "sent.json", folder / "cut"
                if now.exists() and cut.exists():
                    add_run(folder, {"did": "nothing changed, it was cut off twice", "used": used_in(folder)})
                    now.unlink()
                    cut.unlink()
                elif now.exists():
                    cut.touch()
                    # What they sent since has all of it too.
                    now.unlink() if sent.exists() else now.replace(sent)
            except OSError as error:
                print(f"{folder.name}: not tidied, {type(error).__name__}", flush=True)
        self.sweep(time.time())

    def adapters(self):
        """Those in use, the one that was asked for last at the end."""
        folders = sorted(self.folders(), key=lambda folder: (folder / "seen").stat().st_mtime if (folder / "seen").exists() else 0)
        return [adapter for folder in folders for adapter in models_of(folder)]


class Reader:
    """The card that answers, one question at a time. `read(adapter, asked)` gives the log chance of each letter for each order of it."""

    def __init__(self, read):
        self.read, self.card = read, threading.Lock()

    def ask(self, adapter, asked, wait=None):
        if not self.card.acquire(timeout=wait or CARD_WAIT):
            raise TimeoutError
        try:
            return [letters for at in range(0, len(asked), AT_ONCE) for letters in self.read(adapter, asked[at : at + AT_ONCE])]
        finally:
            self.card.release()


def warm(people, read):
    """At a start those that were asked for last are read in. One that cannot be keeps nobody else waiting: that person has recalling's pick."""
    for adapter in people.adapters()[-ON_THE_CARD:]:
        try:
            read(adapter, [FIRST])
        except Exception as error:
            print(f"{name_of(adapter)}: not read in, {type(error).__name__}", flush=True)


def cards():
    """The cards of this machine, by their numbers, with the GB that each has, or None where that is not said."""
    asks = ["nvidia-smi", "--query-gpu=index,memory.total", "--format=csv,noheader,nounits"]
    listed = subprocess.run(asks, capture_output=True, text=True).stdout if shutil.which("nvidia-smi") else ""
    return [(number, round(int(size) / 1024) if size.isdecimal() else None) for number, size in re.findall(r"^(\d+), (\S+)", listed, re.M)]


def learning_on(cards):
    """All but the first, which answers. One alone does both, and has the model twice while it learns, 18 GB each time: with less than so much each night would fail."""
    if len(cards) == 1 and cards[0][1] is not None and cards[0][1] < FOR_BOTH:
        raise SystemExit(f"one card of {cards[0][1]} GB cannot answer and learn: two of 24, or one of 48")
    return [number for number, _ in cards[1:] or cards] or [None]


def night(folder, zone, lines, card, knew=None, base=None):
    """nightly.py, on that card, for the base that answers here: another card may be of another size. It says one line, with none of their words."""
    env = {**os.environ, **({"CUDA_VISIBLE_DEVICES": card} if card else {})}
    done = subprocess.run([sys.executable, HERE / "nightly.py", folder, "--zone", zone, *([] if knew is None else ["--knew", str(knew)]), *(["--base", base] if base else [])], input=lines, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, env=env)
    return f"{folder.name}: {done.stdout.strip()}"


class Learner:
    """Learns from what people sent: each of `cards` for one of them at a time, first who never had a night, then whose last one is longest ago. So nobody has more of
    the cards than others, however often they send. What they sent lies there until it is done, also over a restart, and no longer."""

    def __init__(self, people, reader, night=night, cards=(None,)):
        self.people, self.reader, self.night, self.due = people, reader, night, threading.Condition()
        # Whom a card learns for, and whose folder could not be written: that one is tried again with the next that anybody sends.
        self.at_it, self.stuck = set(), set()
        # When it last learned for each: who has all of theirs forgotten and sends it again is no more in haste than before.
        self.last = {}
        self.threads = [threading.Thread(target=self.run, args=(card,), daemon=True) for card in cards]

    def start(self):
        for thread in self.threads:
            thread.start()

    def teach(self, folder, told):
        new = folder / f"sent.{secrets.token_hex(4)}.new"
        try:
            new.write_text(json.dumps(told))
            new.replace(folder / "sent.json")
        finally:
            new.unlink(missing_ok=True)
        with self.due:
            self.stuck.clear()
            self.due.notify_all()

    def next(self):
        with self.due:
            while True:
                try:
                    self.people.sweep(time.time())
                    waiting = [
                        (max(str((runs_of(folder) or [{}])[-1].get("at") or ""), self.last.get(folder.name, "")), since, folder)
                        for folder in self.people.folders() if folder.name not in self.at_it | self.stuck and (since := waits_since(folder))
                    ]
                    if waiting:
                        folder = min(waiting)[-1]
                        self.at_it.add(folder.name)
                        self.last[folder.name] = f"{datetime.now(timezone.utc):%Y-%m-%dT%H:%M:%SZ}"
                        return folder
                except OSError as error:
                    print(f"nobody learns now, {type(error).__name__}", flush=True)
                self.due.wait(LOOK)

    def run(self, card):
        while True:
            folder, stuck = self.next(), set()
            try:
                self.learn(folder, card)
            except Exception as error:
                # One whose folder cannot be written. All others learn on.
                print(f"{folder.name}: nothing learned, {type(error).__name__}", flush=True)
                stuck = {folder.name}
            self.people.count(folder.name)
            with self.due:
                self.at_it.discard(folder.name)
                self.stuck |= stuck
                # What they sent meanwhile is next.
                self.due.notify_all()

    def learn(self, folder, card):
        sent, now = folder / "sent.json", folder / "now.json"
        # What comes from here on is learned next.
        if sent.exists():
            sent.replace(now)
        before = (folder / "runs.jsonl").stat().st_mtime_ns if (folder / "runs.jsonl").exists() else 0
        try:
            told = json.loads(now.read_text())
            print(self.night(folder, told["zone"], "".join(json.dumps(call) + "\n" for call in told["calls"]), card, told.get("knew")), flush=True)
            for adapter in models_of(folder):
                with contextlib.suppress(Exception):
                    self.reader.ask(adapter, [FIRST], wait=LOOK)
        except Exception as error:
            # Its name alone: its message may hold their words.
            print(f"{folder.name}: nothing learned, {type(error).__name__}", flush=True)
        finally:
            # A night that was killed could not remove its copy of their words.
            shutil.rmtree(folder / "work", ignore_errors=True)
            if not now.exists():
                # They were forgotten meanwhile, and what trains makes the folder anew that it writes to. What they sent since is learned next.
                self.people.forget(folder.name, but="sent.json")
                return
            try:
                if not (folder / "runs.jsonl").exists() or (folder / "runs.jsonl").stat().st_mtime_ns == before:
                    # It was killed, or never began. Without a line nothing says that there was one, and Chief sends it all again at once.
                    add_run(folder, {"did": "nothing changed, it left no word", "used": used_in(folder)})
            finally:
                now.unlink(missing_ok=True)
                (folder / "cut").unlink(missing_ok=True)


class Desk:
    """Does what is asked, each thing once: it is told again until its answer is there."""

    KEPT = 200

    def __init__(self, people, reader, learner):
        self.people, self.reader, self.learner = people, reader, learner
        self.known, self.asking, self.lock = OrderedDict(), set(), threading.Lock()

    def take(self, one):
        """The status and what is said, or None while another line is at it."""
        with self.lock:
            if one["id"] in self.known:
                return self.known[one["id"]]
            self.known[one["id"]] = None
            if len(self.known) > self.KEPT:
                self.known.popitem(last=False)
        answer = self.do(one)
        with self.lock:
            self.known[one["id"]] = answer
        return answer

    def do(self, one):
        person, what = one["person"], one["what"]
        try:
            return getattr(self, what)(person, unpacked(one["body"], MOST[what]) if "body" in one and what in MOST else None) if PERSON.fullmatch(person) and what in ("state", "calls", "pick", "forget") else (404, {"error": "not here"})
        except Exception as error:
            # Its name alone: its message may hold what was asked.
            print(f"{what}: not answered, {type(error).__name__}", flush=True)
            return 503, {"error": "not now"}

    def state(self, person, _):
        folder = self.people.of(person)
        return 200, state_of(folder) if folder else {"ready": False, "learning": False}

    def calls(self, person, sent):
        told = told_in(sent)
        if not told:
            return 400, {"error": "no calls"}
        folder = self.people.welcome(person)
        if not folder:
            return 507, {"error": "no room"}
        self.learner.teach(folder, told)
        return 202, {**state_of(folder), "learning": True}

    def pick(self, person, sent):
        """One after the other, as their Chief asks: all lines would else wait for the card with one person's questions, and nobody else be heard."""
        with self.lock:
            if person in self.asking:
                return 503, {"error": "one at a time"}
            self.asking.add(person)
        try:
            return self.picked(person, sent)
        finally:
            with self.lock:
                self.asking.discard(person)

    def picked(self, person, sent):
        folder = self.people.of(person)
        models = models_of(folder) if folder else []
        if not models:
            return 409, {"error": "no model is used for them"}
        # From how sure on Chief may decide one like it alone, by the night that made these models: another may end while this waits for the card. It holds for the one
        # that was judged, so without that one there is none.
        *judged, adapter = models
        alone = (night_of(folder, "right").get("alone") or {}).get("sure") if judged else None
        asked = asked_in(sent)
        if not asked:
            return 400, {"error": "no question"}
        said = {"letters": self.letters(adapter, asked), **({"judged": self.letters(judged[0], asked)} if alone is not None else {})}
        return 200, {**said, "alone": alone}

    def letters(self, adapter, asked):
        letters = [[round(chance, 4) for chance in one] for one in self.reader.ask(adapter, asked)]
        if not all(isfinite(chance) for one in letters for chance in one):
            raise ArithmeticError
        return letters

    def forget(self, person, _):
        self.people.forget(person)
        return 200, {"ready": False, "learning": False}


class Refused(Exception):
    """Harness's server does not let this one in: it knows no such name with this key, or the clock of one of the two is wrong."""


class Line(threading.Thread):
    """Waits at Harness's server for something to do, does it, and says what came of it."""

    def __init__(self, desk, backend, name, sign):
        super().__init__(daemon=True)
        self.desk, self.name, self.sign, self.server, self.open = desk, name, sign, urlsplit(backend), None

    def send(self, path, body):
        """One request, on the connection that is there where one is. The other side may have closed that, and then it goes on a new one."""
        was_open = self.open is not None
        if not was_open:
            kind = http.client.HTTPConnection if self.server.scheme == "http" else http.client.HTTPSConnection
            self.open = kind(self.server.hostname, self.server.port, timeout=PATIENCE)
        at, once = int(time.time() * 1000), secrets.token_urlsafe(16)
        signed = base64.b64encode(self.sign(f"chief-decide {self.name} {at} {once} {path}".encode())).decode()
        try:
            self.open.request("POST", path, json.dumps(body), {"content-type": "application/json", "user-agent": "harness-decide", "x-harness-signed": f"{self.name}.{at}.{once}.{signed}"})
            answer = self.open.getresponse()
            said = answer.read()
        except Exception as error:
            self.close()
            if was_open and isinstance(error, ConnectionError):
                return self.send(path, body)
            raise
        if answer.status != 200:
            raise Refused if answer.status == 401 else http.client.HTTPException
        return json.loads(said)["data"]

    def close(self):
        if self.open:
            self.open.close()
        self.open = None

    def turn(self):
        for one in self.send(WORK, {"room": self.desk.people.room()})["work"]:
            if answer := self.desk.take(one):
                status, said = answer
                self.send(f"{WORK}/{one['id']}", {"status": status, "said": said})

    def run(self):
        wait, said = 1, None
        while True:
            try:
                self.turn()
                if said:
                    print("the line is there again", flush=True)
                wait, said = 1, None
            except Exception as error:
                if (kind := type(error).__name__) != said:
                    print(f"no line to Harness's server: {kind}", flush=True)
                said = kind
                time.sleep(wait)
                wait = min(2 * wait, LATEST)


def signer(key):
    """Signs with the private key in that file. `openssl` does it, which is on every server: nothing that Python has here can."""
    return lambda text: subprocess.run(["openssl", "dgst", "-sha256", "-sign", key], input=text, capture_output=True, check=True).stdout


def on_the_card(base):
    """`read` for Reader: the base once, and an adapter when it is first asked for or has been trained anew."""
    from model import as_text, chances, load
    from peft import PeftModel
    from safetensors import safe_open

    model, tokenizer = load(base)
    # The one that was asked for last is the last.
    held = {"model": model, "names": {}}

    def read(adapter, asked):
        name = name_of(adapter)
        if held["names"].get(name) != adapter:
            trained_on = json.loads((adapter / "trained.json").read_text())["base"]
            if trained_on != base:
                raise ValueError("trained on another base")
            # Whole, or nothing of it touches what is on the card.
            with safe_open(adapter / "adapter_model.safetensors", "pt"):
                pass
            if not isinstance(held["model"], PeftModel):
                held["model"] = PeftModel.from_pretrained(held["model"], adapter, adapter_name=name).eval()
            else:
                # By what the card has, and not by what was read in: one that did not fit was gone here and stood there, or the other way about, and
                # that person was refused until the next start.
                held["names"].pop(name, None)
                if name in held["model"].peft_config:
                    held["model"].delete_adapter(name)
                held["model"].load_adapter(adapter, adapter_name=name)
        held["names"].pop(name, None)
        held["names"][name] = adapter
        held["model"].set_adapter(name)
        while len(held["names"]) > ON_THE_CARD:
            oldest = next(iter(held["names"]))
            held["names"].pop(oldest)
            held["model"].delete_adapter(oldest)
        return chances(held["model"], tokenizer, [as_text(tokenizer, messages) for messages in asked])

    return read


def alone(here):
    """Held for as long as this lives, and not by what it starts. A second one beside it would take the night that is on for one that was cut off, and remove what that
    writes to: it cost somebody a night (2026-12-31)."""
    lock = open(here / ".lock", "w")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        raise SystemExit(f"{here.name} runs already") from None
    return lock


def main():
    parser = argparse.ArgumentParser(description="Learn from each person's calls, and answer for each with their own model.")
    parser.add_argument("name", help="what this server is called in the backend's CHIEF_DECIDE_SERVERS, where the public half of its key stands")
    parser.add_argument("--backend", default=BACKEND)
    given = parser.parse_args()
    os.umask(0o077)
    here, learning = HERE / "servers" / given.name, learning_on(cards())
    # Before anything there is touched, and kept: it is let go of with the last that knows it.
    lock = alone(here)
    (here / "people").mkdir(exist_ok=True)
    people = People(here / "people", len(learning))
    # Before the card is read in, which takes a minute: it is their words.
    people.tidy()
    from model import BASE

    read = on_the_card(BASE)
    warm(people, read)
    reader = Reader(read)
    learner = Learner(people, reader, functools.partial(night, base=BASE), learning)
    learner.start()
    desk, sign = Desk(people, reader, learner), signer(here / "decide.key")
    lines = [Line(desk, given.backend, given.name, sign) for _ in range(LINES)]
    for line in lines:
        line.start()
    print("ready", flush=True)
    for line in lines:
        line.join()


if __name__ == "__main__":
    main()

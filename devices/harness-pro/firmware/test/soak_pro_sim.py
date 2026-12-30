#!/usr/bin/env python3
"""An hour with the Pro, in the simulator, with the address and undefined-behaviour sanitizers on.

    python3 test/soak_pro_sim.py [minutes] [seed]     60 minutes and seed 1 unless told

A person and a computer do what they do in a day, at random but by the rules of docs/chief.md: talks that either begins,
answers in pieces that come early, late or too late, taps that cut Chief off, end what they say or end the talk, decisions
that come, go, turn green and change places, quiet, Live and its lines (docs/live-talk.md) or, on some days, its notes, closer looks, chimes, a computer that locks, a cable
that is pulled, a Chief that ends and comes back. Whatever happens, no frame breaks a rule: one recording at a time, each
ended once; one end for each clip, heard whole only if it was; each talk over once; nothing but a swipe or the side button
changes the screen; no word on the light; no microphone nobody sees; no row that moves under a finger, and a tap for none but
the row that was there; no think, silence or speech longer than it may be. Every few minutes all of it rests, and a plain
talk and a plain note still work. The clock is the simulator's, so an hour takes a minute or two.
"""
import base64
import heapq
import json
import os
import random
import struct
import subprocess
import sys
import tempfile
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
os.environ.setdefault("PRO_SIM_TEST", "soak_pro_sim")
from pro_sim_driver import Sim, crc16, frame

MINUTES = float(sys.argv[1]) if len(sys.argv) > 1 else 60
SEED = int(sys.argv[2]) if len(sys.argv) > 2 else 1
R = random.Random(SEED)
MODES = "advice", "auto", "ask"
LIGHT, PAGES = ("off", "chief", "listen", "waiting"), {"off", "chief", "listen", "waiting", "decisions", "live", "agent", "ota"}
IDS = [f"{i:08x}-0000-4000-8000-{i:012x}" for i in range(1, 37)]
APP_OF = dict(zip(IDS[30:], ("codex", "codex", "orca", "ghostty", "codex", "orca")))   # these live in other apps


class Broken(Exception):
    pass


class Day:
    def __init__(self, sim):
        self.sim, self.t, self.n, self.todo, self.read, self.log = sim, 0, 0, [], 0, []
        self.host = self.session = self.chief = self.quiet = self.locked = False
        self.welcomed = False                          # the session is up: what the Pro says before that is of the one before
        self.upload = self.clip = self.think = None    # an open recording, a clip on its way or playing, a think Chief owes an answer
        self.talk = False     # a talk is on, as the computer has it from what it heard and said
        self.came = self.shown = 0         # when Chief last came
        self.lines, self.line, self.fresh = SEED % 4 != 0, None, []   # the computer knows lines; whom the talk is with, None Chief; the green tiles
        self.agents, self.others = [], {}              # everybody; and of those the ones of other apps, each with its app
        self.list, self.green = [], set()              # the decisions that wait, and those an agent took
        self.rows_seen = set()
        # What Chief does with them, as the computer has it and as it last said ("?" not yet), and where a tap went that it has not said too.
        self.mode, self.mode_said, self.mode_tap, self.mode_seen = R.choice((None, *MODES)), "?", None, None
        self.late = {}        # recordings that ended, and wait for the computer's word
        self.lost = set()     # recordings the computer knows nothing of since the cable was out
        self.cut = {}         # clips the computer has let go of, whose end may be told yet
        self.ended = False    # … and one that was heard whole, with which its talk was over
        self.ident = self.waiting = 0
        self.loud, self.heard_at = 0, 0                # how loud they speak now, and when they last did
        self.noise = 0                                 # how loud the desk is without them
        self.going = False   # Chief is about to go
        self.places, self.changed_places = [], 0       # the keys on the glass, and since when
        self.finger, self.touched = False, 0           # a finger is on the glass, and when it last came or went
        self.wants = {}           # what each key of Live should be, and since when
        self.owed = []            # their turns on lines of which the Pro is not told yet whose words they were
        self.looks, self.talked, self.swiped = 0, False, 0   # looks at the glass; a talk was on at the last one; when they last went to another screen
        self.thinks_since = None
        self.counts = {}
        self.noted = None                              # whom the last one that ended was for
        self.held = False                              # nothing new is begun: a rest, and the plain talk after it

    # ---- time ----
    def at(self, ms, do, *args):
        self.n += 1
        heapq.heappush(self.todo, (self.t + ms, self.n, do, args))

    def run(self, until):
        while self.todo and self.todo[0][0] <= until:
            at, _, do, args = heapq.heappop(self.todo)
            self.t = max(self.t, at)
            do(*args)
        self.cmd(at=max(self.t, until))   # the Pro's clock goes on until then, also where the last thing that happened told it nothing

    def count(self, what):
        self.counts[what] = self.counts.get(what, 0) + 1

    def rule(self, ok, what):
        if not ok:
            raise Broken(what)

    # ---- the cable ----
    def cmd(self, **c):
        c.setdefault("at", self.t)
        self.t = self.shown = max(self.t, c["at"])   # what the glass shows is of then
        if set(c) - {"at", "pcm"}:
            self.log.append(c if len(json.dumps(c)) < 200 else {k: (v if len(json.dumps(v)) < 80 else "...") for k, v in c.items()})
        del self.log[:-900]
        if "touch" in c:
            self.finger, self.touched = bool(c["touch"][-1][0]), c["at"]
        a = self.sim.cmd(c)
        looks = self.looks
        self.rule(a.get("fault") is None, f"a fault: {a.get('fault')}")
        while self.read < len(self.sim.sent):
            m = self.sim.sent[self.read]
            self.read += 1
            self.log.append({"pro": m, "at": self.t})
            if not self.welcomed and m["t"] != "hello":   # a cable out for a third of a second: the Pro goes on, the computer starts anew
                self.lost.add(m.get("uploadId"))
            if m["t"] != "hello" and (not self.welcomed or m.get("uploadId", m.get("id") if m["t"] == "chief.played" else "") in self.lost):
                continue
            getattr(self, "on_" + m["t"].replace(".", "_"), lambda m: None)(m)
        if len(self.sim.sent) > 5000:
            del self.sim.sent[:self.read]
            self.read = 0
        if "screen" in a and self.looks == looks:   # else what the Pro said was answered, and the glass has been looked at since
            self.look(a["screen"])
        return a

    def rx(self, *msgs):
        for m in msgs:
            if self.host:
                seq, self.sim.seq = self.sim.seq, self.sim.seq + 1   # first: what the Pro asks meanwhile is answered in between
                self.cmd(rx=base64.b64encode(frame(dict(m, seq=seq))).decode())

    def pcm_frame(self, ident, offset, total, n):
        body = bytes([1, 2]) + struct.pack("<H", 12 + n) + struct.pack("<III", ident, offset, total) + bytes(n)
        self.acked = None
        self.cmd(rx=base64.b64encode(b"\xa5\x48" + body + struct.pack("<H", crc16(body))).decode())
        self.rule(self.acked is not None and self.acked[0] == ident, f"a frame of clip {ident} is answered")
        return self.acked[1]

    # ---- what a person sees must always be so ----
    def look(self, s):
        self.looks += 1
        places = [h["id"] for h in s["hits"] if h["action"] == "follow"]
        if places != self.places:   # a finger that comes down so soon after means the key that stood there before
            self.places, self.changed_places = places, self.t
        if s["dark"]:   # it keeps its last picture, and shows none
            self.rule(not s["mic"] and s["light"] == "rests", f"in the dark the microphone is {'open' if s['mic'] else 'shut'} and Chief {s['light']}")
            self.thinks_since = None
            return
        self.rule(s["page"] in PAGES, f"a page nobody knows: {s['page']}")
        self.rule(len(s["hits"]) <= 32, "more touches than fit")
        for h in s["hits"]:
            self.rule(h["x"] >= 0 and h["y"] >= 0 and h["x"] + h["w"] <= 720 and h["y"] + h["h"] <= 720, f"a touch off the glass: {h}")
        if s["page"] in ("off", "chief", "listen"):
            words = [r["text"] for r in s["runs"] if "text" in r]
            self.rule(not words, f"words on the light ({s['page']}, {s['light']}): {words}")
        if s["talk"] and not s["line"] and not self.talked and s["light"] == "speaks" and self.t - self.swiped > 1500:
            self.rule(s["page"] in LIGHT, f"Chief begins, and the glass shows {s['page']}")
        self.talked = s["talk"]
        if s["light"] == "speaks" and self.clip:
            self.clip["sounded"] = True
        self.rule(s["page"] in LIGHT or not [h for h in s["hits"] if h["action"] == "chief"], "something of Chief's on another screen")
        if s["mic"] and not s["note"] and not s["line"]:
            self.rule(s["light"] == "listens" and s["page"] == "listen", f"Chief's microphone is open, and the glass shows {s['page']}")
        if s["line"] and s["light"] in ("listens", "speaks"):   # off Live the last words of a line may be on their way
            self.rule(s["page"] == "agent" or s["page"] == "live" and s["line"] in [h["id"] for h in s["hits"] if h["action"] == "follow"], f"the line to {s['line']} {s['light']}, and its tile is not on {s['page']}")
        self.rule(s["page"] != "agent" or not s["line"] or s["look"] == s["line"], "a closer look at another than the one they talk with")
        self.rule(not self.chief or not self.welcomed or not self.lines or self.shown - self.came < 2600 or set(s["news"]) == set(self.fresh), f"green is {s['news']}, and should be {self.fresh}")
        self.rule(not s["mic"] or not s["note"] or s["page"] in ("live", "agent"), "a note is open where nobody sees its tile")
        if s["page"] == "live":
            self.look_at_keys(s)
            self.rule(self.finger or self.shown - self.touched < 1100 or not s["shade"], f"the grid stands between two rows, and nobody holds it: {s['shade']}")
        self.rule(s["talk"] or s["light"] == "rests" and not s["lit"], f"no talk is on, and the light {s['light']}, lit {s['lit']}")
        since = self.t - self.mode_tap[1] if self.mode_tap else 9999
        if s["page"] == "decisions" and self.chief and self.mode_said != "?" and not 2900 < since < 4200:   # where nothing moves the Pro looks once a second
            want, shown = self.mode_tap[0] if since < 3000 else self.mode_said, self.mode_word(s)
            self.rule(shown == want, f"the mode is {want}, and the glass shows {shown}: said {self.mode_said}, tapped {self.mode_tap}")
        self.rule(self.mode_word(s) != "ask" or not [r for r in s["runs"] if r.get("text", "").startswith("Option")], "a pick in Ask")
        ids = [r["id"] for r in s["rows"]]
        self.rule(len(ids) == len(set(ids)) and len(ids) <= 57, "a row is there twice")
        self.rule(all(-49 * 126 <= r["y"] <= 57 * 126 for r in s["rows"]), "a row stands nowhere")
        if s["light"] != "thinks" or s["note"]:   # his answer waits behind a note, however long that is
            self.thinks_since = None
        elif self.thinks_since is None:
            self.thinks_since = self.t
        self.rule(self.thinks_since is None or self.t - self.thinks_since < 130000, "it thinks for ever")   # a minute, and one more for bytes on their way

    def look_at_keys(self, s):   # as they are drawn: none of them while the grid is between two rows
        keys, on = s["keys"], {"" if s["awaits"] else s["line"], s["note"] if s["mic"] else ""} - {""}   # on: somebody talks there, they or the agent
        lit = {s["line"]} & {*keys} if s["awaits"] == "its voice" else set()
        wants = {k: "the light" if k in on else "lit" if k in lit else "green" if k in s["news"] else "black" for k in keys}
        told = self.chief and self.welcomed and self.lines and not self.going   # else green is who asks
        self.wants = {k: self.wants[k] if self.wants.get(k, ("", 0, 0))[::2] == (w, told) else (w, self.shown, told) for k, w in wants.items()}
        for k, b in keys.items():
            self.rule(not (b["light"] and b["green"]), f"the key of {k} is green, and has the light")
            self.rule(b["is"] == "up" or self.finger or self.shown - self.touched < 300, f"the key of {k} stays {b['is']}")
            self.rule(b["is"] != "down" or self.finger or self.shown - self.touched < 230, f"the key of {k} is held, and by no finger")
            want, since, _ = self.wants[k]
            if self.shown - since < 400:   # on its way there
                continue
            self.rule((b["light"], b["seen"] > 0) == ((255, False) if want == "the light" else (0, True)), f"the key of {k} should be {want}, and has {b}")
            self.rule(not told or b["green"] == (255 if want in ("lit", "green") else 0), f"the key of {k} should be {want}, and new is {s['news']}: {b}")
            self.rule(want != "lit" or b["lamp"] == 15, "the one they wait for is not lit")
        self.rule(len({b["lamp"] for k, b in keys.items() if b["green"] and k not in lit | on and b["is"] == "up"}) < 2, "they do not blink together")
        if s["app"]:
            self.rule(s["app"] in [a["id"] for a in s["apps"]] and len(s["apps"]) > 1, f"{s['app']} is chosen, and not in the line")
            self.rule(all(APP_OF.get(k, "harness") == s["app"] for k in keys), f"{s['app']} is chosen, and {[k for k in keys if APP_OF.get(k, 'harness') != s['app']]} are there")
            self.count("looks at one app")

    @staticmethod
    def mode_word(s):   # what stands at the top right
        return next((r["text"].lower() for r in s["runs"] if r.get("text", "").lower() in MODES and r["x"] > 360 and r["y"] < 84), None)

    def screen(self):
        s = self.sim.screen()
        self.look(s)
        return s

    # ---- the computer ----
    def on_hello(self, m):
        self.rule(m["chief"] == "v5", "the hello says chief v5")
        self.asked = False
        self.at(R.randint(20, 300), self.greet, self.session)   # once connected it only asks whether the computer is still there
        if not self.session:
            self.session = True
            self.count("sessions")

    def greet(self, again):
        if not (self.host and self.session):
            return
        self.welcomed = True
        self.rx({"t": "welcome", "proto": 3, "app": "Harness", "machine": {"id": "m1", "name": "Mac"}, "selected": "m1", "voiceLang": "en",
                 "features": ["resync", "apps.switch", "question.tier", "needs", "needsText", "settings", "player.library"]})
        if again:   # with a word from Chief each time, whatever he or the person is in the middle of
            if self.chief:
                self.came = self.t
                if R.random() < .3:
                    self.fresh = []
                self.rx({"t": "chief.ready", **({"lines": True} if self.lines else {})})
                if self.fresh:
                    self.rx({"t": "chief.news", "ids": self.fresh})
                self.tell_list()
            return
        self.rx({"t": "settings.set", "muted": False})
        self.roster()
        if self.locked:
            self.rx({"t": "sleep"})
        if R.random() < .5:
            self.rx({"t": "chief.gone"})   # not there yet
        self.at(R.randint(10, 12000), self.chief_ready)

    def restart(self):   # Harness starts again: it knows nothing of the session before, numbers nothing yet, and asks who is there
        if self.host and not self.held:
            self.count("restarts")
            self.cmd()   # first: what the Pro still said
            self.forget()
            self.talk, self.sim.seq, self.asked = False, 0, True
            self.cmd(rx=base64.b64encode(frame({"t": "hello"})).decode())
            self.rule(not self.asked, "asked who it is, it does not say")
        self.at(R.randint(60000, 500000), self.restart)

    def forget(self):   # all that belonged to the session
        self.lost |= {*self.late, self.upload and self.upload["id"], self.clip and self.clip["id"]}
        if self.clip:
            self.clip["over"] = True   # no more of it is sent
        self.session = self.welcomed = self.chief = False
        self.mode_said, self.mode_tap = "?", None
        self.upload = self.clip = self.think = None
        self.late, self.owed = {}, []

    def roster(self):   # the window's agents, and those of other apps, whom the library alone knows. One computer in three knows none of them
        ids = IDS[R.randint(0, 5):R.randint(6, 30)]
        self.others = {} if SEED % 3 == 0 else {k: APP_OF[k] for k in R.sample(IDS[30:], R.randint(0, 5))}
        self.agents = ids + [*self.others]
        self.rx({"t": "agents.begin"}, *[{"t": "agent", "id": k, "name": f"Agent {i}", "engine": R.choice(("claude", "codex", "terminal")), "machineId": "m1",
                                          "machine": "Mac", "host": "harness", "caps": "svfa"} for i, k in enumerate(ids)], {"t": "agents.end", "total": len(ids), "tab": "d1"},
                {"t": "swarms", "selected": f"d{R.randint(1, 3)}", "tiles": [], "items": [{"id": f"d{n}", "name": f"Team {n}", "agents": len(ids[n::3]), "panes": len(ids[n::3]), "agentIds": ids[n::3]} for n in range(1, 4)]},
                *self.line_of_apps())

    def line_of_apps(self):   # an app that has agents, our own first; and with one alone none
        held = ["harness"] + sorted({*self.others.values()})
        return [] if SEED % 3 == 0 else [{"t": "apps", "shown": "", "apps": [{"id": k, "name": k.title(), "count": len([v for v in self.others.values() if v == k]) or len(self.agents) - len(self.others), "waiting": 0, "working": 0}
                                                                          for k in held] if len(held) > 1 else []}]

    def chief_ready(self):
        if self.session and not self.chief:
            self.chief = True
            self.fresh, self.came = [], self.t
            self.rx({"t": "chief.ready", **({"lines": True} if self.lines else {})}, {"t": "chief.keys", "ids": R.sample(self.agents, min(5, len(self.agents)))})
            self.tell_list()

    def tell_news(self, ids):   # the green tiles, whole. While they are on Live nothing moves for it
        tiles = lambda s: [h["id"] for h in s["hits"] if h["action"] == "follow"] if s["page"] == "live" and not s["dark"] else None
        self.cmd()   # up to now: it may have come to rest since it was last looked at
        was = tiles(self.screen())
        self.fresh = ids = [k for k in ids if not self.talk or k != self.line][:9]   # the one they are on is not among them, from the press to its over
        self.rx({"t": "chief.news", "ids": ids})
        glides = self.finger or self.t - self.touched < 1100   # by their own stroke
        self.rule(was is None or glides or self.t - self.came < 3100 or tiles(self.screen()) == was, "the tiles moved while they are on Live")

    def takes_out(self, k):   # they hear it now
        if self.session and self.chief:
            self.tell_news([i for i in self.fresh if i != k])

    def tell_list(self):   # DECISIONS as it is now, in pages of twelve
        rows, self.mode_said, picks = self.list, "?", self.mode in MODES[:2]
        self.rx({"t": "chief.light", "waiting": len(rows)}, *[{"t": "chief.list", "total": len(rows), "at": at, **({"mode": self.mode} if self.mode else {}), "items": [
            dict(id=f"d{i}", topic=f"Topic {i}", agent=f"Agent {i % 30}", **({"urgent": True} if i % 7 == 0 else {}),
                 **({"pick": f"Option {i}" + " and some more of it" * (i % 4)} if picks and i % 3 else {})) for i in rows[at:at + 12]]}
            for at in range(0, max(1, len(rows)), 12)])
        if self.mode_tap and (self.mode == self.mode_tap[0] or self.t - self.mode_tap[1] >= 3000):
            self.mode_tap = None
        self.mode_said = self.mode if self.chief else "?"

    def take_mode(self, mode):
        if self.session and self.chief:
            self.mode = mode
            self.tell_list()

    def decide(self):   # one comes, one goes, they change places
        what = R.random()
        if what < .45 and len(self.list) < 49:
            self.ident_d = getattr(self, "ident_d", 0) + 1
            self.list.insert(R.randint(0, len(self.list)), self.ident_d)
        elif what < .8 and self.list:
            i = R.choice(self.list)
            if R.random() < .5:
                self.rx({"t": "chief.sent", "id": f"d{i}"})
                self.count("decided")
            self.list.remove(i)
        elif what < .9:
            R.shuffle(self.list)
        elif what < .93:   # by voice, or at another Pro
            self.mode = R.choice((None, *MODES))
        else:
            self.list = self.list[:R.choice((0, 3, 49))] + [getattr(self, "ident_d", 0) + k + 1 for k in range(R.choice((0, 0, 5, 20)))]
            self.ident_d = max(self.list + [getattr(self, "ident_d", 0)])
            self.list = self.list[:49]
        self.tell_list()

    def chief_gone(self):
        if self.session and self.chief and not self.held:
            self.count("Chief ended")
            self.fresh, self.going = [], True   # what is new is his to say, and from here on green is who asks
            self.rx({"t": "chief.gone"})   # first: with it comes what the Pro still said
            self.chief = self.talk = self.going = False
            self.think = None
            self.at(R.randint(500, 20000), self.chief_ready)

    def on_resync(self, m):
        self.count("asks again")
        self.at(R.randint(20, 200), lambda: self.session and self.roster())

    def news(self):   # what comes by itself
        if self.session and not self.held:
            if R.random() < .03:
                self.sim.seq += 1   # a frame is lost on the way
            what = R.random()
            if what < .3 and self.agents:
                k = R.choice(self.agents)
                self.rx(R.choice(({"t": "turn.started", "agentId": k}, {"t": "turn.done", "agentId": k}, {"t": "turn.error", "agentId": k, "message": "Tests failed"},
                                  {"t": "turn.activity", "agentId": k, "action": "Reading files", "elapsedSeconds": 9})))
            elif what < .4:
                self.roster()
            elif what < .5 and self.agents:
                self.rx({"t": "needs", "total": 1, "items": [{"id": f"n{R.randint(1, 9)}", "agentId": R.choice(self.agents), "ageS": 5, "kind": "card", "act": "v", "text": "Ship it?", "ring": R.random() < .5}]})
            elif what < .55:
                self.rx({"t": "needs", "total": 0, "items": []})
            elif what < .72 and self.chief:
                self.decide()
            elif what < .73 and self.chief:
                self.cmd()   # what the Pro says until now is of a talk that is still on
                self.talk = False
                self.rx({"t": "chief.over"})
                self.count("over elsewhere")
            elif what < .8:
                self.rx({"t": "chief.control", "op": "volume", "volume": R.randint(0, 100)})
            elif what < .85:
                self.rx({"t": "toast", "text": "Queued for Agent 3."})
            elif what < .92 and self.chief and self.lines:
                self.count("news")
                self.tell_news(R.sample(self.agents, min(R.randint(0, 5), len(self.agents))))
            elif self.chief and not self.clip:
                self.speak(None)
        self.at(R.randint(500, 9000), self.news)

    def agent_says(self, k):   # a while after it had their words. On its open line it says it, else its key turns green for it
        if not (self.session and self.chief) or self.held or k not in self.agents:
            return
        if self.talk and self.line == k and R.random() < .8:
            if self.clip or self.think:
                self.at(R.randint(300, 3000), self.agent_says, k)
            else:
                self.speak({"line": k} if R.random() < .5 else None, by_itself=True)
            return
        if R.random() < .3:
            self.ident += 1
            self.rx({"t": "chief.say", "id": self.ident, "to": k, "answer": False, "about": "", "ends": True})
            self.rule(self.pcm_frame(self.ident, 0, 0, 4096) == -1 or self.talk and self.line == k, f"{k} speaks, and they are not on its line")
            if self.talk and self.line == k:   # it had one sentence, and stops in the middle of it
                return
            self.count("agents that speak off their line, refused")
        self.tell_news([k] + [i for i in self.fresh if i != k])

    def speak(self, answers, by_itself=False):   # one to four sentences, each when the voice has made it; `answers`: the think it is for. On a line it is the agent's
        to = self.line if self.talk else None
        if not (self.session and self.chief) or self.clip or to and answers is None and not by_itself:
            return
        self.ident += 1
        said = [R.randint(400, 4000) * 32 for _ in range(R.choice((1, 1, 2, 3, 4)))]
        while sum(said) > 512000:
            said.pop()
        c = self.clip = {"id": self.ident, "in": 0, "sent": 0, "total": None, "alone": R.random() < .4, "over": False, "ends": R.random() < .15, "answer": answers is not None, "since": self.t,
                         "about": f"d{R.choice(self.list)}" if self.list and not to and R.random() < .6 else "", "to": {"to": to} if to else {}}
        if self.think is answers:
            self.think = None
        self.rx({"t": "chief.say", "id": c["id"], "answer": c["answer"], "about": c["about"], "ends": False, **c["to"]})
        wait = 0
        for i, n in enumerate(said):
            wait += R.choice((R.randint(50, 900), R.randint(50, 900), R.randint(50, 900), R.randint(900, 2500), R.choice((5000, 15000, 24000, 26500)) if R.random() < .3 else 100))
            self.at(wait, self.made, c, n, i == len(said) - 1)
        self.count("clips of agents" if to else "clips")

    def explains(self, c):   # what a hold has done, unless they did something else since
        if self.clip is not c:
            return
        if self.talk or self.think or self.locked:
            self.clip = None
            return
        self.rx({"t": "chief.say", "id": c["id"], "answer": False, "about": "", "ends": True})
        self.made(c, R.randint(900, 2500) * 32, True)
        s = self.screen()
        self.rule(not c["over"] or s["dark"] or s["note"], "what a hold has done is not taken")
        self.count("sentences to a hold")

    def made(self, c, n, last):   # the voice has made one more sentence of it
        if c["over"]:
            return
        c["in"] += n
        if last:
            c["total"] = c["in"]
        self.pump(c)

    def pump(self, c):
        while not c["over"] and self.session:
            n = min(4096, c["in"] - c["sent"])
            end = c["total"] is not None and c["sent"] + n == c["total"] and (not c["alone"] or not n)
            if not n and not end:
                return
            if end:
                self.rx({"t": "chief.say", "id": c["id"], "answer": c["answer"], "about": c["about"], "ends": c["ends"], **c["to"]})
            held = self.pcm_frame(c["id"], c["sent"], c["total"] if end else 0, n)
            if held < 0:
                c["over"] = True
                if not c.get("sounded"):   # refused from the start, or cut before he began: nothing more is told of it
                    self.clip = None
                    self.cut[c["id"]] = c
                    self.count("refused")
                    if c["to"]:   # they were saying something: it comes again right after
                        self.at(R.randint(200, 2000), self.agent_says, c["to"]["to"])
                return
            if held == c["sent"] and n:   # the clip before it still leaves the speaker
                self.at(200, self.pump, c)
                return
            self.rule(held == c["sent"] + n, f"clip {c['id']} holds {held}, not {c['sent'] + n}")
            c["sent"] = held
            if held >= 8000 or end:   # he begins to speak, now or a tenth of a second on, and with that a talk, if none was on
                if not self.talk:
                    self.line = c["to"].get("to")
                self.talk = c["begun_talk"] = True
                c.setdefault("from", self.t)
            if end:
                c["whole"] = True
                return

    def on_chief_ack(self, m):
        self.acked = (m["id"], m["offset"])

    def on_chief_played(self, m):
        c = self.clip
        if m["id"] in self.cut:
            c = self.cut.pop(m["id"])
            self.is_told(c, m["ok"])
            self.ended = m["ok"] and c["ends"]   # its last word was out just as they held the light: that talk's own end is told yet, and ends nothing
            return
        self.rule(c is not None and c["id"] == m["id"], f"chief.played for a clip that is not there: {m}")
        c["over"] = True
        self.clip = None
        self.is_told(c, m["ok"])

    def is_told(self, c, ok):   # what came of it. 32 bytes are a millisecond
        self.rule(not ok or c.get("whole") and self.t - c["from"] >= c["total"] / 32 - 20, "heard whole, and it was not")
        self.count("heard whole" if ok else "cut or dry")

    def on_voice_begin(self, m):
        self.rule(self.upload is None, "two recordings at once")
        line = m.get("to")
        self.upload = {"id": m["uploadId"], "to": m["agentId"], "since": self.t, "line": line}
        self.heard_at = self.t
        chief = m["agentId"] == "@chief"
        self.rule(not chief or line == (self.line if self.talk else None), f"a recording is for {line}, and they talk with {self.line if self.talk else 'nobody'}")
        self.rule(chief or not (self.lines and self.chief), "a note, where a tile is a line")
        self.count("notes" if not chief else "recordings on lines" if line else "talks")
        self.at(0, self.say_something)
        self.at(50, self.room, self.upload)

    def closes(self, m):
        self.rule(self.upload is not None and self.upload["id"] == m["uploadId"], f"{m['t']} for a recording that is not open")
        u, self.upload = self.upload, None
        return u

    def on_voice_abort(self, m):
        if m["uploadId"] in self.late:   # it went, and is called back
            del self.late[m["uploadId"]]
            return
        self.closes(m)
        self.count("dropped")

    def on_voice_end(self, m):
        u = self.closes(m)
        self.late[u["id"]] = u
        self.noted = u["to"]
        if u["line"]:   # one chief.end for each, in their order, once it is known whose words they were
            self.owed.append(u)
            self.at(R.randint(150, 3500) if not self.held else 300, self.words, u, R.random() < .05 and not self.held)
            return
        how = R.random()
        if how < .93 or self.held:
            self.at(R.randint(150, 900), self.words, u, how < .05 and not self.held)
        else:   # it is never answered: the Pro gives up on it after 65 s
            self.count("never answered")
            self.at(75000, self.late.pop, u["id"], None)
            if u["to"] == "@chief":
                self.think = u

    def words(self, u, refuse):   # the transcriber is done
        if self.late.pop(u["id"], None) is None or not self.session:
            return
        chief = u["to"] == "@chief"
        self.rx({"t": "voice.error", "uploadId": u["id"], "message": "Voice failed"} if refuse else
                {"t": "voice.transcript", "uploadId": u["id"], "text": "" if chief else "go on", **({} if chief else {"agentId": u["to"]})})
        if u["line"]:   # it goes to that agent, whomever they are with by now, or was for somebody in the room; and the agent says something, soon or late
            u["renews"] = not refuse and (self.held or R.random() < .7)
            if u["renews"]:
                self.rx({"t": "chief.sent", "id": "s1", "to": u["line"]})
                self.at(R.randint(1500, 50000), self.agent_says, u["line"])
            while self.owed and "renews" in self.owed[0]:
                was = self.owed.pop(0)
                self.rx({"t": "chief.end", "to": was["line"], **({"renews": True} if was["renews"] else {})})
            return
        if chief and not refuse:
            self.think = u
            self.at(R.randint(100, 3500), self.reply, u)

    def reply(self, asked):
        if self.think is not asked or not self.chief:
            return
        if R.random() < .15 and not self.held:   # on a line: nothing is new after all
            self.think = None
            self.rx({"t": "chief.end", **({"to": asked["line"]} if asked.get("line") else {}), **({"renews": True} if R.random() < .5 else {})})
        else:
            self.speak(asked)

    def on_chief_control(self, m):
        op = m["op"]
        self.count(op)
        # A pause would end the recording, and a voice after it takes back what the computer began.
        self.rule(op not in ("pause", "resume") or self.upload and self.upload.get("spoken"), f"a {op} in mere noise, or after the end")
        self.rule(op != "nothing" or not self.line or not self.talk, "nothing, on a line")
        if op == "pause" and R.random() < .4:   # their sentence is not finished: the computer waits for the rest of it
            self.upload["held"] = self.t + R.choice((R.randint(300, 4050), R.randint(300, 4050), R.randint(4050, 14000)))
            self.at(250, self.hold, self.upload)
        elif op == "resume":
            self.upload["held"] = None
        to = m.get("to")
        if op == "screen":
            page, there = self.sim.screen()["page"], {"light": LIGHT, "live": ("live", "agent"), "decisions": ("decisions",)}[m["screen"]]
            self.rule(self.lines and (page in there or page in LIGHT), f"it says that they are on {m['screen']}, and the glass shows {page}")
        elif to and op in ("talk", "next"):   # another line: what was on is over with it, and only a talk with Chief is told to be
            self.rule(self.lines and self.chief and (not self.talk or self.line or self.clip and self.clip.get("begun_talk")), f"a line begins in a talk with Chief: {self.talk}, {self.line}")
            again = self.talk and self.line == to   # it speaks, or is to say what is new: they talk
            green = to in self.sim.screen()["news"]   # as they saw it: the computer may know better by now
            self.rule(op == "next" and green or op == "talk" and (not green or again), f"{op} for a tile that {'is' if green else 'is not'} green")
            self.talk, self.line, self.think = True, to, None
            if op == "next":
                self.think = ask = {"next": True, "line": to}
                self.at(R.randint(5, 250), self.takes_out, to)
                self.at(R.choice((R.randint(100, 3000), R.randint(100, 3000), R.randint(8000, 14000))), self.reply, ask)
        elif op == "next":
            self.rule(m["decision"] in self.rows_seen, f"a tap for {m['decision']}, which was not there: {self.rows_seen}")
            self.talk, self.line = True, None
            self.think = ask = {"next": True}
            self.at(R.randint(100, 3000), self.reply, ask)
        elif op == "mode":
            self.rule(self.mode_seen and m["mode"] == MODES[(MODES.index(self.mode_seen) + 1) % 3], f"a tap went from {self.mode_seen} to {m['mode']}")
            self.mode_tap = m["mode"], self.t
            if R.random() < .9:   # else it never got there
                self.at(R.randint(10, 1500), self.take_mode, m["mode"])
        elif op == "talk":
            self.rule(not self.talk or self.line or self.clip and self.clip.get("begun_talk"), "a talk begins in a talk")   # one of his that never sounded, or a line they left
            self.talk, self.line, self.think = True, None, None
        elif op == "nothing":
            self.rule(self.talk is None or self.talk and to == self.line, f"nothing for {to}, and they are with {self.line}, talk {self.talk}")   # None: the cable was out for a moment
            if R.random() < .7:
                self.at(R.randint(50, 1500), self.speak, None)
        elif op == "over" and m["by"] == "end" and self.ended:
            self.ended = False
        elif op == "over":
            self.rule(self.talk is not False and m["by"] in ("silence", "tap", "end"), f"over by {m.get('by')}, and a talk was {self.talk}")
            was, self.talk = self.line, False
            self.count("over by " + m["by"])
            if was and R.random() < .3:   # it has more for them
                self.at(R.randint(5, 200), self.agent_says, was)
        elif op in ("quiet", "voice"):
            self.quiet = op == "quiet"
            if m.get("by") == "hold":   # said again after a chief.ready it ends nothing
                if self.clip:
                    self.clip["over"] = True
                    self.cut[self.clip["id"]] = self.clip
                self.talk, self.think = False, None
                self.ident += 1
                self.clip = {"id": self.ident, "in": 0, "sent": 0, "total": None, "alone": R.random() < .4, "over": False, "ends": True, "answer": False, "about": "", "to": {}}
                self.at(R.choice((5, 20, 40, 300)), self.explains, self.clip)

    def on_player_library_get(self, m):
        at, page = m.get("offset", 0), self.agents[m.get("offset", 0):][:12]
        self.rx({"t": "player.library", "request": m.get("request"), "offset": at, "total": len(self.agents), "machines": 1,
                 "rows": [{"id": k, "machineId": "m1", "name": f"Agent {k[-2:]}", "engine": "codex", "status": "idle", "ageSeconds": 60, **({"app": self.others[k], "caps": "sv"} if k in self.others else {})} for k in page]})

    def ping(self):
        if self.session:
            self.rx({"t": "ping"})
        self.at(4000, self.ping)

    def lock(self):
        if not self.held:
            self.count("locks")
            self.locked = True
            self.rx({"t": "sleep"})
            self.talk = False
            self.at(R.randint(3000, 150000), self.unlock)
        self.at(R.randint(200000, 900000), self.lock)

    def unlock(self):
        self.locked = False
        self.rx({"t": "wake"})

    def unplug(self):
        if not self.held:
            self.count("unplugged")
            self.cmd(host=False)   # first: with it comes what the Pro still said
            self.forget()
            self.host = False
            self.talk = None   # out for a third of a second, the Pro's talk goes on; longer, it is over
            self.at(R.choice((350, 900, 5000, 20000)), self.plug)
        self.at(R.randint(300000, 900000), self.unplug)

    def plug(self):
        self.host = True
        self.sim.seq = 0
        self.cmd(host=True)

    # ---- the person ----
    def say_something(self):   # words and pauses, for as long as the microphone is open
        if self.held or self.upload is None:   # in a rest it is the plain talk that speaks
            self.loud = self.loud if self.held else 0
        elif self.upload["line"] and self.upload.get("spoken") and not self.loud and R.random() < .5:   # they have said it, and press again
            self.press_again(self.upload)
        elif not self.loud:
            self.loud = R.choice((0, 0, 500, 3000, 9000))
            self.noise = 0 if self.loud else R.choice((0, 0, 700, 3000, 12000))   # keys, paper, a chair
            self.at(R.randint(200, 3000) if self.loud else R.choice((R.randint(100, 700), R.randint(100, 700), 1500, 4000)), self.say_something)
        else:
            self.loud = 0
            self.at(R.choice((R.randint(100, 700), 1300, 3000)), self.say_something)

    def press_again(self, u):
        tile = self.sim.hit("follow", u["line"])
        if tile and self.screen()["page"] in ("live", "agent") and self.screen()["line"] == u["line"] and self.upload is u and self.t - self.changed_places > 450 and self.t - u["since"] > 750:   # they may be on another key, and this is still being sent
            self.tap(tile)
            self.run(self.t + 250)
            self.rule(self.upload is not u and (not self.talk or self.line != u["line"]), "a press on the tile of the open line does not end it")   # by now they may be on another
            self.count("pressed again")
        self.at(500, self.say_something)

    def hold(self, u):   # it keeps the microphone open, until they go on, or for as long as it will wait
        if self.upload is not u or not self.chief or not u["held"]:
            return
        self.count("holds of the microphone")
        if self.t >= u["held"]:
            self.rx({"t": "chief.heard", "over": True})
            self.run(self.t + 200)
            self.rule(self.upload is not u or not u.get("word"), "it has waited, and the recording is not over")
            return
        self.rx({"t": "chief.heard", "hold": True})
        if u.get("word") and not self.screen()["mic"] and not self.screen()["dark"]:   # they have just shut it: its end is on the way
            self.run(self.t + 200)
            self.rule(self.upload is not u, "held, and the microphone is shut")
        self.at(250, self.hold, u)

    def room(self, u):   # what the microphone hears, 50 ms at a time
        if self.upload is not u:
            return
        level = self.loud or self.noise or R.choice((0, 40, 90))
        if self.loud:
            self.heard_at, u["spoken"] = self.t, True
            if u["to"] == "@chief" and not self.held and R.random() < .08:   # a word, as the computer makes it out
                u["word"] = True
                self.rx({"t": "chief.heard"})
        elif u["to"] == "@chief" and not self.held and R.random() < .001:   # the computer made out what the Pro did not
            u["spoken"] = u["word"] = True
            self.rx({"t": "chief.heard"})
            if R.random() < .5:   # and no more after it
                self.at(R.randint(300, 2400), self.rx, {"t": "chief.heard", "over": True})
        hums = self.loud or not self.noise   # as a voice does
        for i in range(5):
            block = struct.pack("<40h", *[-level] * 20 + [level] * 20) * 4 if hums else struct.pack("<160h", *(R.randint(-level, level) for _ in range(160)))
            if self.upload is u:
                self.cmd(at=self.t + (10 if i else 0), pcm=base64.b64encode(block).decode())
        if self.upload is u and u["to"] == "@chief":
            self.rule(self.t - self.heard_at < 22500 or self.clip and self.t - self.heard_at < 30000, "a microphone is open though nobody speaks")
        self.at(10, self.room, u)

    def touch(self, *points):   # [down, x, y, ms from now]. What the glass shows as the finger comes down stays under it
        at = self.t
        self.cmd()   # up to now: the glass may have changed by itself since it was last looked at
        before = self.screen()
        self.rows_seen = {r["id"] for r in before["rows"]}
        self.mode_seen = self.mode_word(before)
        x, y = points[0][1:3]
        self.cmd(at=at, touch=[[1, x, y, at]])
        if len(points) == 2 and not self.held and R.random() < .3 and self.session and self.chief:   # the list changes under it
            down = self.screen()
            self.decide()
            self.cmd(at=at + points[-1][3] - 1)
            if before["page"] == "decisions" == self.screen()["page"] and not before["dark"] and not self.sliding(down):
                self.rule([(r["id"], r["y"]) for r in self.screen()["rows"]] == [(r["id"], r["y"]) for r in down["rows"]], "a row moved under the finger")
        self.cmd(at=at + points[-1][3], touch=[[d, x, y, at + ms] for d, x, y, ms in points[1:]])
        after = self.screen()
        sideways = abs(points[-1][1] - x) >= 60
        self.rule(sideways or after["page"] in LIGHT and before["page"] in LIGHT or after["page"] == before["page"] or {before["page"], after["page"]} <= {"live", "agent"} or
                  "waiting" in (before["page"], after["page"]) or before["dark"] or
                  after["page"] in LIGHT and (after["talk"] or before["talk"]) or before["page"] in LIGHT and not after["talk"],   # a talk brings the light, and its end leaves it
                  f"a touch that was no swipe went from {before['page']} to {after['page']}")

    @staticmethod
    def sliding(s):   # a slide that was on its way ends, also under a finger. As it begins the rows stand on whole places, and one is empty
        ys = [r["y"] for r in s["rows"]]
        return any(y % 126 for y in ys) or ys[:1] > [0] or any(b - a != 126 for a, b in zip(ys, ys[1:])) or any(r["green"] for r in s["rows"])

    def tap(self, h, ms=80):
        x, y = h["x"] + h["w"] // 2, h["y"] + h["h"] // 2
        self.touch([1, x, y, 0], [0, x, y, ms])

    def corner(self):
        if not self.held and self.screen()["page"] == "decisions":
            self.count("modes")
            self.tap({"x": R.randint(365, 700), "y": R.randint(2, 70), "w": 10, "h": 10})

    def again(self, h):
        if not self.held:
            self.count("tapped twice")
            self.tap(h)

    def swipe(self, x0, x1, y=330):
        self.swiped = self.t
        self.touch([1, x0, y, 0], [1, (x0 + x1) // 2, y, 80], [0, x1, y, 160])

    def stroke(self):   # along the grid, or the names above it: slowly or quickly, let go as it moves or after a rest; and now and then a finger catches it
        names, ms, far, rests = R.random() < .3, R.choice((60, 100, 180, 400)), R.randint(40, 420) * R.choice((-1, 1)), R.choice((0, 0, 90))
        def at(k): return (360 + far // 2 - far * k // 5, 40) if names else (360, 392 + far // 2 - far * k // 5)
        self.touch(*[[1, *at(k), ms * k // 5] for k in range(6)], *([[1, *at(5), ms + rests]] if rests else []), [0, *at(5), ms + rests + 15])
        self.count("strokes along the names" if names else "strokes")
        if not names and R.random() < .6:
            self.at(R.choice((30, 90, 200, 400)), self.catch)

    def catch(self):   # it stands still under the finger, which means none of the keys
        self.cmd()   # up to now: it may have come to rest
        s = self.screen()
        if self.held or s["dark"] or s["page"] != "live" or s["shade"] < 255 or s["talk"] or s["note"]:
            return
        since = self.t
        self.count("caught")
        self.touch([1, 130, 400, 0], [0, 130, 400, R.choice((40, 120, 700))])
        meant = [m["pro"] for m in self.log if "pro" in m and m["at"] >= since and m["pro"]["t"] in ("voice.begin", "agent.open") and m["pro"].get("agentId") != "@chief" or
                 "pro" in m and m["at"] >= since and m["pro"]["t"] == "voice.begin" and m["pro"].get("to")]
        self.rule(not meant, f"a finger that caught the grid pressed a key: {meant}")

    def person(self):
        if not self.held:
            s, what = self.screen(), R.random()
            hits = s["hits"]
            if what < .02:
                self.cmd(button="press")
            elif what < .025:
                self.cmd(button="press")
                self.cmd(at=self.t + 800, button="hold")
            elif s["page"] == "decisions":
                rows = [h for h in hits if h["action"] == "decision"]
                if what < .45 and rows:
                    self.tap(R.choice(rows))
                    self.count("rows")
                elif what < .75:
                    y = R.choice((200, 600))
                    self.touch([1, 300, y, 0], [1, 302, 400, 90], [1, 303, 800 - y, 170], [0, 303, 800 - y, 200])
                elif what < .9:
                    self.swipe(610, 110)
                elif [h for h in hits if h["action"] == "mode"]:
                    for k in range(R.choice((1, 1, 2, 3))):   # on to the one they want
                        self.at(k * R.choice((200, 450, 800)), self.corner)
            elif s["page"] in LIGHT:
                if what < .5 and (hits or s["page"] == "off"):   # dim: he may come for it yet
                    h = R.choice(hits or [{"x": 0, "y": 96, "w": 720, "h": 480}])
                    self.tap(h)
                    if R.random() < .2:   # as many do by habit
                        self.at(R.randint(80, 690), self.again, h)
                elif what < .55:
                    self.touch([1, 360, 350, 0], [1, 364, 352, 600], [1, 362, 351, 1220], [0, 362, 351, R.choice((1230, 1300, 2500))])
                    self.count("holds")
                elif what < .65:
                    self.touch([1, 360, 470, 0], [1, 362, 400, 90], [1, 366, 300, 170], [0, 366, 300, 200])
                elif what < .85:
                    left = R.random() < .5
                    self.swipe(*((610, 110) if left else (110, 610)))
                    self.count("to Live" if left else "to DECISIONS")
            elif what < .62 and hits:
                self.tap(R.choice(hits), R.choice((80, 80, 80, 650)))
            elif what < .72:
                self.stroke()
            elif what < .76:
                self.swipe(620, 200, 40)
            elif what < .86:
                self.swipe(110, 610)
            elif what < .92:
                self.touch([1, 360, 690, 0], [1, 361, 600, 90], [0, 361, 520, 180])
            else:
                self.touch([1, R.randrange(720), R.randrange(720), 0], [0, R.randrange(720), R.randrange(720), R.randint(20, 900)])
        self.at(R.choice((R.randint(150, 1500), R.randint(500, 4000), R.randint(2000, 9000), R.randint(5000, 60000) if R.random() < .3 else 700)), self.person)

    # ---- all of it rests, and a plain talk and a plain note still work ----
    def rest(self):
        self.held = True
        self.loud = self.noise = 0
        for _ in range(60):
            self.run(self.t + 3000)
            if self.locked:
                self.unlock()
            if not self.host:
                self.plug()
            if self.session and not self.chief:
                self.run(self.t + 2500)
                self.chief_ready()
            s = self.screen()
            if s["dark"] or s["note"]:   # they switched it off: the first touch only wakes it. Or a note is open: Chief waits
                self.cmd(button="press")
            elif self.clip or self.late or not self.session or not self.chief or s["light"] == "thinks":
                pass
            elif s["mic"] or s["page"] not in LIGHT or s["talk"]:
                self.cmd(button="press")
            elif self.quiet:
                self.touch([1, 360, 350, 0], [1, 361, 351, 1220], [0, 361, 351, 1300])
            elif s["page"] == "chief" and s["light"] == "rests":
                break
        else:
            raise Broken(f"it does not come to rest: {self.screen()['page']}, {self.screen()['light']}")
        self.list = []
        self.tell_list()
        self.rx({"t": "needs", "total": 0, "items": []})
        self.run(self.t + 1500)
        talks, clips, ends = self.counts.get("talks", 0), self.counts.get("clips", 0), self.ends()
        self.tap(self.screen()["hits"][0])
        self.run(self.t + 200)
        self.rule(self.upload is not None and self.upload["to"] == "@chief" and self.screen()["mic"], "a plain tap does not open the microphone")
        self.speaks(1200)
        self.run(self.t + 1500)
        self.rule(self.upload is None and self.counts["talks"] == talks + 1, "a plain pause does not end the words")
        for _ in range(60):   # its pieces may be far apart
            self.run(self.t + 2000)
            if self.ends() > ends:
                break
        self.rule(self.counts.get("clips", 0) == clips + 1 and self.ends() == ends + 1, "a plain question gets no answer")
        self.run(self.t + 1000)
        self.rule(self.screen()["mic"] == self.talk == self.screen()["talk"], "after his answer the microphone is open, or the talk was over with it")
        if self.talk:
            self.cmd(button="press")
        self.rule(not self.talk and not self.screen()["talk"], "the side button does not end the talk")
        self.swipe(610, 110)
        self.run(self.t + 300)
        tile = next((h for h in self.screen()["hits"] if h["action"] == "follow" and h["id"] not in self.screen()["news"]), None)
        if tile and self.lines:
            self.tap(tile)
            self.run(self.t + 200)
            self.rule(self.upload is not None and self.upload["line"] == tile["id"] and self.screen()["mic"], "a plain press on a tile is no line")
            first = self.upload
            self.speaks(900)
            self.run(self.t + 3000)
            self.rule(self.upload is not None and self.upload is not first and self.upload["line"] == tile["id"] and self.screen()["mic"] and self.talk, "after a plain pause their turn is not over, or the line is with it")
            self.run(self.t + 16400)   # twenty seconds from their last word
            self.rule(self.upload is not None and self.talk and self.screen()["mic"], "the line is over too soon")
            self.run(self.t + 3000)
            self.rule(self.upload is None and not self.talk and not self.screen()["talk"] and not self.screen()["mic"], "twenty seconds without a word, and the line is not over")
            self.tap(tile)
            self.run(self.t + 200)
            self.speaks(900)
            self.tap(tile)
            self.run(self.t + 250)
            self.rule(self.upload is None and not self.talk and not self.screen()["mic"] and not self.screen()["talk"], "their press does not end the line")
            self.run(self.t + 6000)
        elif tile:
            self.tap(tile)
            self.run(self.t + 200)
            self.rule(self.upload is not None and self.upload["to"] == tile["id"], "a plain tap on a tile records no note")
            self.speaks(900)
            self.tap(tile)
            self.run(self.t + 200)
            self.rule(self.upload is None and self.noted == tile["id"], "a second tap does not send it")
            self.run(self.t + 1200)
            self.rule(self.screen()["keys"][tile["id"]]["seen"], "a second tap, and its key is not as it was")
        self.run(self.t + 3000)
        self.swipe(110, 610)
        self.run(self.t + 300)
        self.rule(self.screen()["page"] == "chief", "a swipe does not find the light")
        self.list = [900001, 900002, 900003]
        self.tell_list()
        self.swipe(110, 610)
        self.run(self.t + 300)
        s = self.screen()
        self.rule(s["page"] == "decisions" and [r["id"] for r in s["rows"]] == ["d900001", "d900002", "d900003"], f"a swipe does not find the decisions: {s['page']}, {s['rows']}")
        self.tap(next(h for h in s["hits"] if h["id"] == "d900002"))
        self.run(self.t + 50)
        self.rule(self.screen()["lit"] == "d900002" and self.think, "a plain tap on a row does not ask for it")
        self.run(self.t + 30000)
        for _ in range(20):
            if not self.clip:
                break
            self.run(self.t + 2000)
        if self.screen()["talk"]:
            self.rule(self.screen()["page"] in LIGHT, "the talk of a row is not on the light")
            self.cmd(button="press")
        self.run(self.t + 1500)
        self.rule(self.screen()["page"] == "decisions" and not self.screen()["talk"], "the list is not back after the talk of a row")
        self.cmd(button="press")
        self.run(self.t + 500)
        self.rule(self.screen()["page"] == "chief" and not self.screen()["talk"], "the side button does not find the light")
        self.list = []
        self.tell_list()
        self.count("plain talks after a rest")
        self.held = False

    def ends(self):   # clips that were heard, cut or ran dry
        return self.counts.get("heard whole", 0) + self.counts.get("cut or dry", 0)

    def speaks(self, ms):
        self.loud = 4000
        self.run(self.t + ms)
        self.loud = 0


with tempfile.TemporaryDirectory(prefix="pro-soak-") as out:
    subprocess.run(["bash", os.path.join(HERE, "pro_sim.sh"), os.path.dirname(HERE), out], check=True)
    Sim.bin, Sim.out = os.path.join(out, "pro_sim"), out
    os.environ["ASAN_OPTIONS"] = "quarantine_size_mb=4:" + os.environ.get("ASAN_OPTIONS", "")
    # Every other day the end of a recording takes its time, as on the board, where a task of its own sends the last of it.
    sim, began = Sim("soak", *([f"sends={(15, 40, 90)[SEED // 2 % 3]}"] if SEED % 2 else [])), time.time()
    day = Day(sim)
    rss = lambda: int(subprocess.run(["ps", "-o", "rss=", "-p", str(sim.p.pid)], capture_output=True, text=True).stdout or 0) // 1024
    try:
        day.plug()
        for first, do in ((4000, day.ping), (3000, day.news), (2500, day.person), (90000, day.restart), (240000, day.lock), (400000, day.unplug)):
            day.at(first, do)
        for ms in range(200000, int(MINUTES * 60000), 420000):
            day.at(ms, day.chief_gone)
        early = None
        while day.t < MINUTES * 60000:
            day.run(day.t + 300000)
            day.rest()
            early = early or (rss() if day.t > MINUTES * 15000 else None)
        grown = rss() - (early or rss())
        day.rule(grown < 24, f"the simulator holds {grown} MB more than after a quarter of the time")
    except (Broken, SystemExit) as why:
        print(f"soak_pro_sim: FAIL at {day.t / 60000:.1f} min, seed {SEED}: {why}", file=sys.stderr)
        for line in day.log[-int(os.environ.get("SOAK_LINES", 30)):]:
            print("  ", json.dumps(line)[:220], file=sys.stderr)
        with open(sim.stderr, errors="replace") as err:
            print(err.read()[-6000:], file=sys.stderr)
        sys.exit(1)
    print(f"soak_pro_sim: {day.t / 60000:.0f} minutes, seed {SEED}, in {time.time() - began:.0f} s: " + ", ".join(f"{v} {k}" for k, v in sorted(day.counts.items(), key=lambda x: -x[1])))

#!/usr/bin/env bash
# The Pro sim (pro_sim.c): the Pro's own firmware built for the host and driven over JSON lines, as the dial eval's
# Built with sanitizers. A person's day with Chief and Live, by touch, sound and the computer's frames alone.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
fw="$(cd "$here/.." && pwd)"
out="$(mktemp -d)"
trap 'rm -rf "$out"' EXIT
bash "$here/pro_sim.sh" "$fw" "$out"
python3 - "$out/pro_sim" "$here/pro_sim_fixture.jsonl" "$out" "$fw" <<'PY'
import base64, json, math, os, random, re, struct, sys
from PIL import Image

sim_bin, fixture_path, out, fw = sys.argv[1:5]
with open(fixture_path, encoding="utf-8") as f:
    FIXTURE = [json.loads(line) for line in f if line.strip()]
RING_AT = next(i for i, m in enumerate(FIXTURE) if m["t"] == "agents.begin")
RING = [m for m in FIXTURE if m["t"] == "agent"]
sys.path.insert(0, os.path.join(fw, "test"))
from pro_sim_driver import Sim, check, crc16, failures, frame
Sim.bin, Sim.out = sim_bin, out


def button(k): return sim.screen()["keys"].get(k, {"green": 0, "lamp": 0, "is": "", "seen": 0, "works": None, "light": 0, "pet": ""})   # a key of Live as it is drawn: how much there is of the green, of its figure and of the ring, and what its pet does
def sends(k): return button(k)["pet"] == "sends" and not button(k)["seen"] and not button(k)["light"] and not button(k)["green"]   # they hung up: its pet sends their words, once


sim = Sim("pro")

# 1. Hello: the Pro greets a host that drives the port, with the capabilities pro_cable.c names.
answers = [sim.cmd({"at": 0, "host": True}), sim.cmd({"at": 260})]   # its next turn is at most 251 ms away: at 260
hello = next((m for m in sim.sent if m.get("t") == "hello"), {})
check(hello.get("board") == "pro", f"the hello names board pro: {hello}")
check(hello.get("chief") == "v5" and "played" not in hello, f"the hello says chief v5: {hello}")
caps = {"swarms": "members-v1", "recap": "long-v1", "activity": "steps-v1", "stats": "turn-v1", "player": "library-v1",
        "ota": "v1", "appFilter": "all", "questionTier": "v1", "appCards": "v1", "needs": "v1"}
check(all(hello.get(k) == v for k, v in caps.items()), f"the hello names its capabilities: {hello}")
check(type(answers[1]["next"]) is int and answers[1]["next"] > 0, f"next is a time after 0: {answers[1]['next']}")

# 2. Idle tick: with nothing to draw, the link's reader still wakes within 100 ms.
a = sim.rx(300, FIXTURE[:1])
check(a["next"] <= 400, f"after the welcome the next wake is at most the link's idle tick: {a['next']}")

# A roster sent before Chief is ready must not expose any navigation.
sim.rx(400, FIXTURE[1:])
sim.cmd({"at":800})
check(not sim.screen()["hits"] and sim.screen()==sim.drawn, "an early roster leaves the startup light alone")
sim.rx(900,[dict(t="chief.ready")])
t = 1200
sim.cmd({"at": t + 200, "touch": [[1, 600, 360, t], [1, 380, 360, t + 80], [0, 110, 360, t + 200]]})
t += 500
sim.cmd({"at":t})
card = sim.hit("pick_app","claude")
home_hits = sim.screen()["hits"]
if card: sim.tap(t,card)
t += 500
sim.rx(t, FIXTURE[RING_AT:])
t+=100
sim.cmd({"at":t})
screen=sim.screen()
check(sim.drawn==screen and screen["page"]=="live","app opens in Live")
# 4. screen: the apps with their rings, named hits, the drawn text.
claude = next((app for app in screen["apps"] if app["id"] == "claude"), {})
check(claude.get("count") == 2, f"apps gives Claude's count: {claude}")
check([(x["id"], x["name"], x["state"], x["failed"]) for x in claude.get("agents", [])]
      == [(m["id"], m["name"], "idle", False) for m in RING],
      f"apps gives Claude's agents with their names, states and failed flags: {claude}")
check(screen["appShown"] == "claude", f"appShown: {screen['appShown']}")
check(all(re.fullmatch(r"[a-z_]+", h["action"]) for h in home_hits) and
      {"pick_app"} <= {h["action"] for h in home_hits}, f"hits name their actions: {home_hits}")
check(any(RING[0]["name"] in r.get("text", "") for r in screen["runs"]), "Live draws its agent's name")
# A name with a quote, a backslash and a control byte, and over 200 bytes of UTF-8: every answer stays one JSON line.
odd = dict(RING[0], id="5f1c0de0-0000-4000-8000-0000000000ff", name='Say "hi" \\ back\x01 ' + "đề" * 40)
sim.rx(t, [{"t": "agents.begin"}, odd, {"t": "agents.end", "total": 1, "tab": "", "view": "machine"}])
t += 5000   # past the touch's quiet: the host's focus moves the Pro
sim.cmd({"at": t})
sim.rx(t, [{"t": "focus", "agentId": odd["id"]}])
sim.cmd({"at": t + 100})
screen = sim.screen()
names = [x["name"] for app in screen["apps"] for x in app["agents"]]
check(any(n.startswith('Say "hi" \\ back\x01') for n in names), f"the odd name comes back as it is: {names}")
check(any("Say" in r.get("text", "") for r in screen["runs"]), "Live draws the odd name")

# Rasterize the real screen.
png = os.path.join(out, "s.png")
check(sim.cmd({"png": png}).get("png") is True, "png answers true")
want = (16, 20, 24)   # the top left of Live's plate, #151618, in the panel's bits and its grain
with Image.open(png) as im:
    im.load()
    check(im.format == "PNG" and im.mode == "RGB" and im.size == (720, 720), f"png writes a 720 x 720 RGB PNG: {im}")
    check(im.getpixel((0, 0)) == want, f"the png's ground is Live's plate: {im.getpixel((0, 0))} != {want}")

# 6. pcm: a clip the cable refuses (larger than a frame) ends the recording, and the render pass after it shows that
# in the same answer, as rx, touch and button do.
t += 3000
tile=sim.hit("follow",odd["id"])
check(tile is not None,"the odd name has its own voice key")
if tile: sim.tap(t,tile)
t+=900
sim.cmd({"at":t})
check(sim.screen()["mic"],"tapping a key records a note")
a = sim.cmd({"at": t, "pcm": base64.b64encode(bytes(8194)).decode()})
check(sim.sent[-1].get("t") == "voice.abort", f"a refused clip aborts the utterance: {sim.sent[-1]}")
check(not sim.screen()["mic"],"a refused clip ends the note")
t+=3000
if tile: sim.tap(t,tile)
t += 900
sim.cmd({"at": t})
begin = next((m for m in reversed(sim.sent) if m.get("t") == "voice.begin"), {})
up, agent = begin.get("uploadId", ""), begin.get("agentId", "")
listening = sim.screen()
check(listening["mic"] and len(up)==16 and agent==odd["id"],"record the chosen worker")
def texts(s):   # the text runs, in order: the pet's cells move with the clock, the words would be text
    return [r["text"] for r in s["runs"] if "text" in r]


words = "Open a new pull request"
sim.rx(t, [{"t": "voice.partial", "uploadId": up, "n": 1, "text": words, "stable": 4, "cut": False, "state": "live"}])
s = sim.screen()
check(s["mic"] and texts(s)==texts(listening),"voice.partial leaves the recording alone")
t+=500
if tile: sim.tap(t,tile)
t+=300
sim.cmd({"at":t})
check(any(m.get("t")=="voice.end" and m.get("uploadId")==up for m in sim.sent),"second tap ends the upload")

sim.rx(t, [{"t":"voice.transcript","uploadId":up,"agentId":agent,"text":words},{"t":"turn.started","agentId":agent}])
sim.cmd({"at":t+50})
check(not any(words in x for x in texts(sim.screen())),"partial transcript never replaces Live")
sim.p.stdin.close()
check(sim.p.wait(timeout=5)==0,"the sim exits cleanly")
# ---- Chief, as a person uses it (docs/chief.md). Every step is a touch, a sound or a frame of the computer's. -----
READY = [dict(t="chief.ready"), dict(t="chief.light", waiting=0), dict(t="chief.list", total=0, at=0, items=[]), dict(t="chief.keys", ids=[])]


def boot(name, *frames, args=()):   # a Pro on the cable of a computer that runs Chief
    global sim
    sim = Sim(name, *args)
    sim.cmd({"at": 0, "host": True})
    sim.cmd({"at": 0})
    sim.rx(300, FIXTURE[:1])
    sim.rx(500, [*READY, *frames])
    sim.cmd({"at": 800})


def ends(what):
    began, closed = [m["uploadId"] for m in sim.sent if m["t"] == "voice.begin"], [m["uploadId"] for m in sim.sent if m["t"] in ("voice.end", "voice.abort")]
    check(all(len(u) == 16 for u in began) and len({*began}) == len(began) and {*closed} <= {*began}, f"{what}: each recording has an id of its own, whole: {began}")
    sim.p.stdin.close()
    check(sim.p.wait(timeout=5) == 0, what + " exits cleanly")


def light(): return sim.screen()["light"]
def page(): return sim.screen()["page"]
def mic(): return sim.screen()["mic"]
def sent(kind): return [m for m in sim.sent if m["t"] == kind]
def count(kind): return len(sent(kind))
def ops(): return [m["op"] for m in sent("chief.control") if m["op"] not in ("pause", "resume")]   # what touches asked of Chief
def hushes(): return [m["op"] for m in sent("chief.control") if m["op"] in ("pause", "resume")]   # the pauses in what they say
def overs(): return [m["by"] for m in sent("chief.control") if m["op"] == "over"]   # by what each talk was over
def lasts(): return [m.get("by") for m in sent("chief.control") if m["op"] == "last"]   # by what the microphone was shut for good
def talk(): return sim.screen()["talk"]
def upload(): return sent("voice.begin")[-1]["uploadId"]
def hello_of(s): return next((m for m in s.sent if m.get("t") == "hello"), {})


def colour():   # the light as the eye sees it, from the pixels of its ring
    path = os.path.join(out, "light.png")
    sim.cmd({"png": path})
    with Image.open(path) as pic:
        ring = pic.convert("RGB").crop((160, 156, 560, 556)).tobytes()
    lit = [ring[i:i + 3] for i in range(0, len(ring), 3) if max(ring[i:i + 3]) > 110]
    if len(lit) < 500:
        return "off"
    r, g, b = (sum(p[k] for p in lit) / len(lit) for k in range(3))
    return "red" if r > b + 40 else "green" if g > r + 40 and g > b + 20 else "blue" if b > r + 40 else "silver"


def bright():   # how much light the ring gives. While one of the two talks it is more than twice what it is at rest
    path = os.path.join(out, "bright.png")
    sim.cmd({"png": path})
    with Image.open(path) as pic:
        return sum(p for p in pic.convert("L").crop((160, 156, 560, 556)).tobytes() if p > 12) // 10000


def pixels():
    path = os.path.join(out, "pixels.png")
    sim.cmd({"png": path})
    with open(path, "rb") as f:
        return f.read()


def wordless(what):   # the light shows no words, whatever happens
    check(page() in ("chief", "listen", "off") and not texts(sim.screen()), what + ": the light, and no word on it")


def capture(number):   # PRO_REVIEW_DIR: an unlabelled walk through the real frames
    folder = os.getenv("PRO_REVIEW_DIR")
    if folder:
        os.makedirs(folder, exist_ok=True)
        sim.cmd({"png": os.path.join(folder, number + ".png")})


def press(t, x=360, y=330):
    sim.cmd({"at": t + 90, "touch": [[1, x, y, t], [0, x, y, t + 90]]})


def long_press(t, x=360, y=352):   # a second and a half, a little unsteady
    sim.cmd({"at": t + 1500, "touch": [[1, x, y, t], [1, x + 4, y + 1, t + 600], [1, x + 2, y - 1, t + 1200], [0, x, y - 3, t + 1500]]})


def stroke_up(t, start=470):
    sim.cmd({"at": t + 200, "touch": [[1, 360, start, t], [1, 362, start - 70, t + 90], [1, 366, start - 170, t + 170],
                                      [0, 366, start - 170, t + 200]]})


def slide(t, left):
    x, y = (610, 110) if left else (110, 610)
    sim.cmd({"at": t + 160, "touch": [[1, x, 330, t], [1, 360, 330, t + 80], [0, y, 330, t + 160]]})
    sim.cmd({"at": t + 200})


def scroll(t, start, end):   # one stroke in the grid, or in the list. The finger rests before it leaves, and what it moved comes to rest
    sim.cmd({"at": t + 160, "touch": [[1, 330, start, t], [1, 330, (start + end) // 2, t + 40], [1, 330, end, t + 80], [1, 330, end, t + 155],
                                      [0, 330, end, t + 160]]})
    sim.cmd({"at": t + 520})


def sound(t, until, level, step=10):   # what the room and the person sound like to the microphone, as 10 ms blocks
    block = base64.b64encode(struct.pack("<40h", *[-level] * 20 + [level] * 20) * 4 * (step // 10)).decode()   # it hums, as a voice does
    for at in range(t, until, step):
        sim.cmd({"at": at, "pcm": block})


R = random.Random(7)


def rattle(t, until, level, every=1):   # keys, paper, a chair: as loud as a voice, and it hums nothing
    for at in range(t, until, 10):
        some = [R.randint(-level, level) for _ in range(160)] if (at - t) // 100 % every == 0 else [R.randint(-60, 60) for _ in range(160)]
        sim.cmd({"at": at, "pcm": base64.b64encode(struct.pack("<160h", *some)).decode()})
        if (at - t) % 4000 == 0:
            sim.rx(at, [dict(t="ping")])


def voices(seed, seconds, rms, who=1, speaks=lambda t: True):
    """People who speak: each hums at a pitch that moves, syllable by syllable, with the hiss of their breath. As loud as [rms] while they do."""
    r, out = random.Random(seed), [0.0] * int(16000 * seconds)
    for _ in range(who):
        pitch, pace, shift, phase = r.uniform(95, 230), r.uniform(3.2, 5), r.uniform(0, 6), 0.0
        for i in range(len(out)):
            t = i / 16000
            phase += pitch * (1 + .12 * math.sin(2.1 * t + shift)) / 16000
            loud = max(0.0, math.sin(6.2832 * pace * t + shift) + .35) if speaks(t) else 0.0
            if loud:
                a = 6.2832 * phase
                out[i] += loud * (math.sin(a) + .7 * math.sin(3 * a + 1) + .5 * math.sin(7 * a) + .25 * r.gauss(0, 1))
    heard = [x for i, x in enumerate(out) if speaks(i / 16000)]
    much = rms / math.sqrt(sum(x * x for x in heard) / len(heard))
    return [x * much for x in out]
CROWD = voices(3, 6, 1190, who=7)   # a full office as the owner's: it never goes quiet, and it hums all the time
def hear(t, until, said=(), since=0, room=CROWD):   # the room, and over it what they say from [since] on; every 10 ms, as the microphone gives it
    for at in range(t, until, 10):
        i = (at - since) * 16
        block = [room[(at * 16 + k) % len(room)] + (said[i + k] if 0 <= i + k < len(said) else 0) for k in range(160)]
        sim.cmd({"at": at, "pcm": base64.b64encode(struct.pack("<160h", *(max(-32768, min(32767, int(x))) for x in block))).decode()})
        if at % 4000 == 0:
            sim.rx(at, [dict(t="ping")])


def wait(t, until):   # nothing happens, but the computer's pings
    for at in range(t, until, 4000):
        sim.rx(at, [dict(t="ping")])
    sim.cmd({"at": until})


def pcm(t, ident, offset, n, last=False):   # one frame of a clip, the total in its last alone; what the Pro answers it
    return raw_pcm(t, ident, offset, offset + n if last else 0, n)


def raw_pcm(t, ident, offset, total, n):
    data = struct.pack("<III", ident, offset, total) + bytes(n)
    body = bytes([1, 2]) + struct.pack("<H", len(data)) + data
    before = count("chief.ack")
    sim.cmd({"at": t, "rx": base64.b64encode(b"\xa5\x48" + body + struct.pack("<H", crc16(body))).decode()})
    acks = sent("chief.ack")
    check(len(acks) == before + 1 and acks[-1]["id"] == ident, f"one ack for each frame of a clip, at {t}")
    return acks[-1]["offset"]


def say(t, ident, answer=False, ends=False, about="", ms=200):   # a clip, from its chief.say to its last byte
    sim.rx(t, [dict(t="chief.say", id=ident, answer=answer, **({"about": about} if about else {}), ends=ends)])
    return add(t, ident, 0, ms)


def add(t, ident, at, ms, last=True):   # that much more of it
    end = at + ms * 32
    while at < end:
        n = min(4096, end - at)
        if pcm(t, ident, at, n, last and at + n == end) != at + n:
            return False
        at += n
    return True


def played(): return [(m["id"], m["ok"]) for m in sent("chief.played")]


TOPICS = ["Open the beta", "Old or new video", "Price in Europe", "Refund for March", "Release 1.4", "Printer contract", "Name of the app", "Blue or green",
          "Old backups", "Answer a review", "Free plan limits", "Who gets access"]


def rows_of(n, first=0):   # n decisions, as Chief lists them
    return [dict(id=f"d{i}", topic=TOPICS[i % len(TOPICS)], agent=f"Agent {i}") for i in range(first, first + n)]


def listing(rows, total=None, at=0, **more): return dict(t="chief.list", total=len(rows) if total is None else total, at=at, items=rows, **more)


def heard(t):   # the computer has the words: the voice note is over
    sim.rx(t, [dict(t="voice.transcript", uploadId=upload(), text="")])


# ---- The boot, as app_main runs it. The board needs a third of a second for its first frame, and an image that shows
# none is rolled back: whatever greets the Pro meanwhile, the light is on the glass first. --------------------------
def boots(what, *args, greet=None):
    global sim
    if greet is not None:
        args += ("greet=" + base64.b64encode(b"".join(frame(dict(m, seq=i)) for i, m in enumerate(greet))).decode(),)
    sim = Sim("boot-" + what.replace(" ", "-"), *args)
    sim.seq = len(greet or [])
    a = sim.cmd({"at": 0})
    check(page() in ("off", "chief", "waiting") and any(r["w"] == 400 for r in sim.screen()["runs"]), what + ": the light was on the glass before the cable")
    return a


LOCKED = [FIXTURE[0], dict(t="sleep")]
boots("a locked computer", greet=LOCKED)   # 0.1.6401 on the owner's Pro: no frame in 10 s, and back to 0.1.63
check([m["t"] for m in sim.sent][:1] == ["hello"], "it greeted")
sim.rx(400, [dict(t="wake")])
sim.cmd({"at": 500})
check(page() == "off" and colour() == "off", "the unlock shows the light")
ends("a locked boot")
boots("a locked computer with Chief", greet=[*LOCKED, *READY, dict(t="chief.light", waiting=2)])
sim.rx(400, [dict(t="wake")])
sim.cmd({"at": 500})
check(page() == "chief" and colour() == "blue", "the unlock shows the light, which says nothing of what waits")
ends("a locked boot with Chief")
boots("a hand on the side button", "dark")
sim.cmd({"at": 100, "host": True})
sim.rx(400, [FIXTURE[0], *READY])
sim.cmd({"at": 500, "touch": [[1, 360, 330, 450], [0, 360, 330, 500]]})
sim.cmd({"at": 560})
check(page() == "chief" and colour() == "blue" and not mic(), "a touch lights it, and only that")
ends("a dark boot")
boots("no cable")
sim.cmd({"at": 5000})
check(page() == "off", "and it stays")
ends("a boot alone")
boots("a computer that waits for it", greet=[FIXTURE[0], *READY])
sim.cmd({"at": 600})
check(page() == "chief" and colour() == "blue", "lit as soon as Chief is there")
ends("a greeted boot")

# One talk, begun by them: a tap, and from then on nobody taps.
boot("talk")
check(page() == "chief" and light() == "rests" and colour() == "blue", "home is the light, blue and at rest")
wordless("at rest")
check([(h["action"], h["x"], h["y"], h["w"], h["h"]) for h in sim.screen()["hits"]] == [("chief", 0, 96, 720, 480)],
      "the whole middle is the light's, and nothing else is there to touch")
check(not sent("chief.control"), "a Pro that is not quiet has nothing to say at chief.ready")
check(sim.screen()["volume"] == 60, "Chief's words play at 60 until the computer says otherwise")
sim.rx(950, [dict(t="chief.control", op="volume", volume=35)])
check(sim.screen()["volume"] == 35, "the computer sets how loud Chief's words play")
sim.rx(960, [dict(t="chief.control", op="volume", volume=90)])
check(sim.screen()["volume"] == 60, "and never louder than the board has always stood")
capture("01-ready")
still, rested = pixels(), bright()
press(1000)
check(mic() and light() == "listens" and talk() and count("voice.begin") == 1, "a tap opens the microphone as the finger leaves")
check([m["t"] + m.get("op", "") for m in sim.sent if m["t"] in ("chief.control", "voice.begin")] == ["chief.controlseen", "chief.controltalk", "voice.begin"],
      "the computer hears of the talk before its first sound")
begin = sent("voice.begin")[0]
check(begin["agentId"] == "@chief" and not {"focusId", "proposalId", "replyId"} & set(begin), f"the words are Chief's: {begin}")
sim.cmd({"at": 1300})
check(pixels() != still and colour() == "blue" and bright() > 2 * rested, f"a step brighter, and no other colour: it is theirs to speak: {rested} {bright()}")
wordless("listening")
capture("02-listening")
sound(1310, 2100, 4000)
sound(2100, 2500, 0)
check(not hushes(), "a breath is no pause")
sound(2500, 2900, 0)
check(mic() and not count("voice.end") and hushes() == ["pause"], "a short pause is still the person's, but the computer may begin on it")
sim.cmd({"at": 2900})
check(colour() == "blue" and bright() > 2 * rested, f"and the light listens, as the microphone is open: {bright()}")
sound(2900, 3400, 4000)
check(hushes() == ["pause", "resume"], "they go on: told once")
check(bright() > 2 * rested, f"and the light listens on: {bright()}")
sound(3400, 4200, 0)
check(mic() and hushes() == ["pause", "resume", "pause"], "again")
sound(4200, 4600, 0)
check(count("voice.end") == 1 and not mic() and light() == "thinks", "a full pause ends the words once, and the light thinks")
check(hushes() == ["pause", "resume", "pause"], "what was begun on the last pause stands")
wordless("thinking")
capture("03-thinking")
heard(4700)
sim.cmd({"at": 4800})
check(light() == "thinks" and colour() == "blue" and bright() < 2 * rested, f"the words are in: the light thinks on, and is seen to: {bright()}")
check(say(5000, 7, answer=True, ms=400), "the answer is taken")
sim.cmd({"at": 5100})
check(light() == "speaks" and not mic() and not played(), "Chief speaks, the microphone shut")
wordless("speaking")
capture("04-speaking")
sim.cmd({"at": 5700})
check(played() == [(7, True)] and [m["t"] for m in sim.sent if m["t"] in ("chief.played", "voice.begin")] == ["voice.begin", "chief.played", "voice.begin"],
      "the clip reached its end, told once, before the microphone")
sim.cmd({"at": 5750})
check(mic() and count("voice.begin") == 2, "then the microphone opens with no touch")
last = [m["t"] for m in sim.sent if m["t"] in ("chief.ack", "chief.played", "voice.begin")]
check(last[-3:] == ["chief.ack", "chief.played", "voice.begin"], f"in that order: {last}")
wait(6000, 25200)
check(mic() and not overs(), "nineteen seconds of silence are the person's to think")
wait(25200, 26000)
check(not mic() and light() == "rests" and not talk() and count("voice.abort") == 1 and count("voice.end") == 1,
      "after twenty the talk is over, and nothing empty is sent")
check(overs() == ["silence"] and ops() == ["seen", "talk", "over"], f"which the computer hears once: {ops()}")
wordless("over")
# The second one: they say goodbye, and Chief's last words end it.
press(27000)
sound(27200, 27700, 4000)
sound(27700, 28800, 0)
heard(28900)
check(say(29000, 8, answer=True, ends=True, ms=300), "a goodbye")
sim.cmd({"at": 29150})
check(light() == "speaks" and talk(), "is spoken")
wait(29200, 30200)
check(not mic() and not talk() and count("voice.begin") == 3, "and no microphone opens after it")
last = [m["t"] + m.get("op", "") + m.get("by", "") for m in sim.sent if m["t"] == "chief.played" or m.get("op") == "over"]
check(last[-2:] == ["chief.played", "chief.controloverend"], f"the clip was heard, and then the talk was over: {last}")
ends("the talk")

# What a tap on the light means, by what the light did as the finger came down.
boot("taps")
press(1000)
sound(1200, 1700, 4000)
press(1850)
check(count("voice.end") == 1 and light() == "thinks", "while they speak: it ends what they say, and no word is lost")
press(1950)
check(talk() and light() == "thinks", "tapped twice it means the same")
heard(2060)
check(say(2100, 10, answer=True, ms=2000), "the answer")
sim.cmd({"at": 2700})
press(2800)
sim.cmd({"at": 2950})
check(ops()[-1] == "stop" and light() != "speaks", "while Chief speaks: he stops")
sim.cmd({"at": 3100})
check(mic() and talk() and count("voice.begin") == 2 and played() == [(10, False)], "and listens")
check(pcm(3150, 10, 64000, 640) == -1, "the rest of that clip is refused")
sim.cmd({"at": 4000})
press(4100)
check(not mic() and not talk() and overs() == ["tap"] and light() == "rests", "while it listens and nobody speaks: the talk is over")
check(say(5000, 11, ms=300), "Chief begins the next")
sim.cmd({"at": 5350})
sim.cmd({"at": 5600})
check(mic(), "and listens")
press(5650)
check(mic() and overs() == ["tap"], "a finger that was on its way to stop him ends nothing: he is silent, and listens")
sound(5900, 6400, 4000)
sound(6400, 7570, 0)
check(light() == "thinks", "a pause ends what they say")
press(7600)
check(light() == "thinks" and talk(), "a tap right after it meant just that")
heard(7800)
wait(7900, 9000)
press(9000)
check(light() == "rests" and not talk() and overs() == ["tap", "tap"], "a second later it ends the talk")
check(not say(9200, 12, answer=True), "and the late answer is not said")
check(ops().count("talk") == 1, "a talk that Chief began is not theirs to announce")
ends("the taps")

# They tap and say nothing: Chief may bring what waits. If they speak first, he does not.
boot("led", dict(t="chief.light", waiting=2))
press(1000)
sim.cmd({"at": 3400})
check(ops() == ["seen", "talk"] and mic(), "they lead: Chief says nothing by himself")
sim.cmd({"at": 3700})
check(ops() == ["seen", "talk", "nothing"], "two and a half seconds, and nobody spoke")
sim.rx(4000, [dict(t="chief.say", id=20, answer=False, about="d1", ends=False)])
check(mic(), "the microphone is theirs until he can begin")
check(add(4100, 20, 0, 400), "the first thing that waits")
sim.cmd({"at": 4250})
check(light() == "speaks" and not mic() and count("voice.abort") == 1, "the empty recording is dropped, and he says it")
wait(4300, 4900)
check(mic() and count("voice.begin") == 2, "and listens")
wait(5000, 9000)
check(ops() == ["seen", "talk", "nothing"], "which is said once for each talk")
sim.rx(9100, [dict(t="chief.say", id=21, answer=False)])
sound(9200, 9700, 4000)
check(pcm(9720, 21, 0, 640, last=True) == -1, "they speak before he can go on: he is not heard, they are")
check(mic() and count("voice.abort") == 1, "and not one word is lost")
sound(9750, 10900, 0)
check(count("voice.end") == 1, "they said it")
ends("they lead")

# Chief begins, and never over the person.
boot("first")
check(say(1000, 30, ms=400), "Chief speaks first")
sim.cmd({"at": 1100})
check(light() == "speaks" and talk() and not ops(), "a talk is on")
wait(1200, 1800)
check(mic() and played() == [(30, True)], "and the microphone is open after it, with no tap")
wait(2000, 21800)
check(overs() == ["silence"] and not mic(), "nobody answers: it is over")
check(ops() == ["over"], "with nothing else to tell")
for what, before, after in (("a finger is on the glass", lambda t: sim.cmd({"at": t, "touch": [[1, 360, 600, t]]}), lambda t: sim.cmd({"at": t, "touch": [[0, 360, 600, t]]})),
                            ("they talk", lambda t: (press(t - 90), sound(t, t + 300, 4000)), lambda t: (sound(t, t + 1200, 0), sim.rx(t + 1250, [dict(t="chief.end", renews=True)]), press(t + 2000)))):
    t = 30000 if "finger" in what else 34000
    before(t)
    check(not say(t + 320, 31 + t // 1000), "not while " + what)
    after(t + 400)
sim.cmd({"at": 40000})
check(not talk() and not mic(), "all of it over")
# One more thing, while the microphone has heard nothing.
check(say(41000, 90), "Chief says one thing")
sim.cmd({"at": 41600})
check(mic(), "it listens")
check(say(43000, 91, ms=300), "and has one more, before they say anything")
sim.cmd({"at": 43150})
check(light() == "speaks" and not mic() and count("voice.abort") >= 1, "which comes first")
wait(43200, 43900)
check(mic(), "then it listens again")
wait(44000, 63200)
check(mic(), "for twenty seconds from then on")
wait(63200, 64000)
check(not mic() and overs()[-1] == "silence", "and no longer")
ends("speaking first")

# A press on the light is a press, however long: it begins a talk, stops him, and ends the talk. Nothing on the light sets Chief quiet: that is said to him.
boot("a long press")
long_press(1000)
check(mic() and talk() and ops()[-1] == "talk", f"it begins a talk: {ops()}")
long_press(3500)
check(not mic() and not talk() and light() == "rests" and overs() == ["tap"], f"the next one ends it: {overs()}")
check(say(6000, 40, ms=6000), "Chief speaks")
long_press(7000)
sim.cmd({"at": 8750})
check(played() == [(40, False)] and mic() and ops()[-1] == "stop", f"and one stops him, and the microphone is theirs: {played()} {ops()}")
check(not {"quiet", "voice"} & set(ops()) and colour() == "blue", f"none sets him quiet: {ops()}")
sim.rx(9000, READY)
check(not {"quiet", "voice"} & set(ops()), "nor is a new session told of any quiet")
ends("a long press")

# Nothing said to what he heard: 20 s anew for words that were for him, else what is left of them.
boot("nothing")
def turn(t, ms=400, words=True):   # they say something, and a pause ends it; when that is. `words`: the computer makes them out
    sound(t, t + ms, 4000)
    if words:
        sim.rx(t + ms, [dict(t="chief.heard")])
    sound(t + ms + 10, t + ms + 1190, 0)
    heard(t + ms + 1200)
    return t + ms + 1200
rested = bright()
press(1000)
t = turn(1200)
sim.rx(t + 100, [dict(t="chief.end", renews=True)])
sim.cmd({"at": t + 300})
check(mic() and talk() and light() == "listens", "it listens on")
wait(t + 400, t + 10100)
opened = bright()
wait(t + 10100, t + 19900)
check(mic() and colour() == "blue" and bright() < .75 * opened, f"for twenty seconds, bright for half of them, and sinks as they run out: {opened} {bright()}")
check(bright() > 1.4 * rested, f"but never to its rest: an open microphone does not look like one that is shut: {rested} {bright()}")
wait(t + 19900, t + 20500)
check(overs() == ["silence"], "from then")
wait(t + 20500, t + 20900)
check(colour() == "blue" and bright() < 1.2 * rested, f"and the light rests: {bright()}")
t += 21000
press(t)
wait(t + 200, t + 12000)
end = turn(t + 12000)   # somebody else, or the room
sim.rx(end + 100, [dict(t="chief.end")])
sim.cmd({"at": end + 300})
check(mic(), "noise ends nothing")
wait(end + 400, t + 19900)
check(mic() and overs() == ["silence"], "what was left of the twenty goes on")
wait(t + 19900, t + 20500)
check(not mic() and overs() == ["silence"] * 2, "and no more")
ends("nothing said")

# A full office: something hums in every recording, and nobody talks to Chief. That holds no talk open, whatever the computer
# answers: he listens for twenty seconds in all, and to what begins in the last of them until it could be a word.
def office(name, hums, renews=False, words=()):
    boot(name)
    press(1000)
    at, listened, answered, words = 1100, 0, 0, list(words)
    while talk() and at < 301000:
        sim.rx(at, [dict(t="ping")])
        sound(at, at + 100, 4000 if hums(at - 1000) else 0, 50)
        at += 100
        listened += 100 * mic()
        if words and at - 1000 >= words[0]:
            words.pop(0)
            sim.rx(at, [dict(t="chief.heard")])
        if count("voice.end") > answered:
            answered += 1
            heard(at)
            sim.rx(at + 300, [dict(t="chief.end", renews=renews)])
            at += 300
    recordings = count("voice.begin")
    wait(at, 301000)
    check(overs() == ["silence"] and not mic() and count("voice.begin") == recordings, f"{name}: over, and five minutes later it is: {overs()}")
    ends(name)
    return listened
for name, hums in (("sentences", lambda ms: ms % 3100 < 1700), ("one long murmur", lambda ms: True), ("a word here and there", lambda ms: ms % 900 < 200)):
    for renews in (False, True):
        listened = office(name, hums, renews)
        check(12000 < listened <= 22700, f"{name}: it listened for {listened} ms")
listened = office("a word for somebody else", lambda ms: True, words=[3000])
check(12000 < listened <= 22700, f"nor does a word for somebody else begin them anew: {listened} ms")
listened = office("sentences for somebody else", lambda ms: ms % 3100 < 1700, words=range(500, 300000, 3100))
check(12000 < listened <= 23400, f"nor do sentences for somebody else: {listened} ms")

# Noise: a desk is as loud as who sits at it. It ends no recording, as nobody is heard while the microphone is shut for it.
boot("noise")
check(say(1000, 60), "Chief says something")
sim.cmd({"at": 1500})
check(mic() and count("voice.begin") == 1, "it listens")
rattle(1500, 9000, 3000, 3)   # a knock now and then
rattle(9000, 14000, 3000)     # and paper for five seconds
rattle(14000, 17000, 3000, 14)
check(mic() and count("voice.begin") == 1 and not count("voice.end") and not hushes(), "one recording through all of it, and no word of a pause")
sound(17000, 17250, 350)      # "Hi.", low
rattle(17250, 18280, 60)
check(mic(), "a pause")
rattle(18280, 18360, 60)
check(not mic() and light() == "thinks" and count("voice.end") == 1, "is over 1.1 s after their last sound, however low they spoke")
heard(18400)
sim.rx(18500, [dict(t="chief.end", renews=True)])
rattle(18510, 38900, 3000)
check(light() == "thinks" and not overs() and count("voice.end") == 2, "noise without end does not hold the talk either, and may hide a word: the computer looks")
heard(39000)
sim.rx(39100, [dict(t="chief.end")])
sim.cmd({"at": 39200})
check(not talk() and overs() == ["silence"], f"there was none: it is over by the silence: {overs()}")
press(40000)
rattle(40100, 42300, 3000)
rattle(42300, 42800, 60)
check(ops()[-1] == "nothing", f"they began it, and only rustled: what waits may be brought: {ops()}")
rattle(42800, 43100, 3000)
check(say(43100, 61), "and is, in the middle of a knock")
sim.cmd({"at": 43200})
check(mic() and light() == "listens", "which may be their first word")
rattle(43200, 44200, 60)
check(played()[-1][0] == 61 or light() == "speaks", "it was not: he begins")
wait(44200, 44900)
check(mic() and played()[-1] == (61, True), "and is heard whole")
# A tap where nobody was heard, by the Pro's own ear or by the computer: there is nothing to wait for, the light rests at once.
rattle(44900, 45300, 3000)
rattle(45300, 46800, 60)
aborts, before = count("voice.abort"), lasts()
press(46800)
check(light() == "rests" and not talk() and not mic() and overs()[-1] == "tap", f"a tap after a noise: over at once {light()} {overs()}")
check(count("voice.end") == 2 and count("voice.abort") == aborts + 1 and lasts() == before, "and nothing of it is sent")
press(48000)
wait(48100, 49000)
press(49000)
check(not talk() and count("voice.end") == 2, "with no sound at all as well")
# What the Pro takes for noise the computer may have made out.
press(50000)
rattle(50200, 50500, 3000)
rattle(50500, 50700, 60)
sim.rx(50700, [dict(t="chief.heard")])
rattle(50700, 51200, 60)
check(mic() and hushes() == ["pause"] * 2, "it was a word: its pause counts")
rattle(51200, 51700, 60)
check(light() == "thinks" and count("voice.end") == 3, "and ends it")
heard(51800)
sim.rx(51900, [dict(t="chief.heard")])   # late: that recording is over
sim.rx(51950, [dict(t="chief.end", renews=False)])
sim.cmd({"at": 52100})
check(mic() and talk(), "words for somebody else: it goes on listening")
rattle(52100, 54000, 60)
sim.rx(54000, [dict(t="chief.heard")])   # so low that the Pro heard nothing at all
rattle(54000, 55200, 60)
check(light() == "thinks" and count("voice.end") == 4, "also what it did not hear at all")
# A low word that nobody took for one is not lost: at the end of the twenty seconds the computer finds it.
heard(55300)
sim.rx(55400, [dict(t="chief.end", renews=True)])
sim.cmd({"at": 55500})
rattle(55500, 55800, 3000)
wait(55800, 75700)
check(light() == "thinks" and count("voice.end") == 5 and lasts() == before + ["time"], f"twenty seconds after the last turn: {lasts()}")
heard(75800)
check(say(76000, 62, answer=True), "it was a word: it is answered")
sim.cmd({"at": 76500})
check(mic() and talk(), "and the talk goes on")
check([m["heard"] for m in sent("voice.end")] == [True, False, False, False, False], f"the computer has the word of the Pro's own ear: {[m['heard'] for m in sent('voice.end')]}")
# Keys right after their words are no words of theirs.
sound(77000, 77600, 3000)
sim.rx(77600, [dict(t="chief.heard")])
rattle(77600, 79100, 3000)
check(light() == "thinks" and count("voice.end") == 6 and sent("voice.end")[-1]["heard"], "their pause is one, whatever the desk does")
heard(79200)
sim.rx(79300, [dict(t="chief.end", renews=True)])
sim.cmd({"at": 79400})
# Somebody further away, or music: it hums, and nobody makes out a word. The talk lasts no longer for it.
def hums(t, until, words=False):
    for at in range(t, until, 1000):
        sound(at, min(at + 1000, until), 700)
        sim.rx(at + 990, [dict(t="ping")] + ([dict(t="chief.heard")] if words else []))
hums(79400, 99400)
check(mic(), "to the end of the twenty seconds")
sound(99400, 99700, 700)
check(light() == "thinks" and count("voice.end") == 7, "and no further: the computer looks at it")
heard(99800)
sim.rx(99900, [dict(t="chief.end")])
sim.cmd({"at": 100000})
check(not talk() and overs()[-1] == "silence", "there was no word in it")
press(101000)
for at in range(101200, 131200, 1000):   # as near as they are, with a breath now and then
    sound(at, at + 700, 3000)
    sim.rx(at + 700, [dict(t="ping"), dict(t="chief.heard")])
    sound(at + 700, at + 1000, 40)
check(mic() and talk(), "one that talks to Chief for half a minute is let finish")
rattle(131200, 132500, 60)
check(light() == "thinks" and count("voice.end") == 8, "and has done so after a pause")
heard(132600)
sim.rx(132700, [dict(t="chief.end")])
sim.cmd({"at": 132800})
check(not mic() and not talk() and overs()[-1] == "silence", "it was for somebody else: their twenty seconds are long over")
press(134000)
wait(134100, 153500)
sound(153500, 155500, 3000)   # a voice at the very end of them
check(mic(), "a voice that began in the last of them has a moment for its first word")
sim.rx(155500, [dict(t="chief.heard")])
sound(155500, 158000, 3000)
check(mic(), "with which it is let finish")
ends("noise")

# The owner's office (2026-12-29, 16:29) never goes quiet, so the Pro's own ear heard no pause in it: they said five words, and the
# microphone stayed open for 12 s after them. The computer makes out the words, a second's at a time and 0.25 s behind. The first tells
# the ear whose voice it is, and it hears where that ends. With somebody as loud beside them the words end it: the computer says
# when it has listened on and there were no more, and if its stream hangs, the last word it told of is the end.
SAID = voices(5, 2, 3150, speaks=lambda t: t < .4 or t >= .8)   # "Sure. What is the issue?"
NEIGHBOUR = [x * 2.4 for x in CROWD]   # somebody at the next desk, as loud as they are
for ends_by in ("the ear", "the words", "neither"):
    boot("a crowd")
    check(say(1000, 230, answer=False, ms=600), "Chief asks")
    hear(1900, 6000)
    room, at = CROWD if ends_by == "the ear" else NEIGHBOUR, 6000
    for word in (7000, 8000, *(() if ends_by == "the ear" else (9000,))):   # the last of them is said by 8000
        hear(at, word, SAID, 6000, room)
        sim.rx(word, [dict(t="chief.heard")])
        at = word
    if ends_by == "the ear":
        hear(at, 8700)
        check(mic() and hushes()[-1:] == ["pause"], f"0.7 s after them the computer begins on it: {hushes()}")
        hear(8700, 9350)
        at = 9350
    else:
        hear(at, 10000, room=room)
        check(mic() and light() == "listens" and count("voice.end") == 0, "nothing in the room is quieter than they were")
        at = 10000
    if ends_by == "the words":
        sim.rx(10000, [dict(t="chief.heard", over=True)])
        sim.cmd({"at": 10020})
    elif ends_by == "neither":
        hear(10000, 12950, room=room)
        check(mic(), "a stream that hangs is waited for")
        hear(12950, 13100, room=room)
    check(not mic() and light() == "thinks" and count("voice.end") == 1, f"{ends_by} ends it")
    if ends_by == "neither":
        ends("a crowd")
        continue
    heard(at + 100)
    check(say(at + 200, 231, answer=True, ms=400), "an answer")
    sim.cmd({"at": at + 450})
    check(light() == "speaks" and at + 450 < 8000 + 3000, "which begins within three seconds of their last word")
    hear(at + 900, at + 2000)
    sim.rx(at + 2000, [dict(t="chief.heard", over=True)])   # of the recording before
    hear(at + 2000, at + 2500)
    check(mic() and count("voice.end") == 1, "one that comes late ends nothing that is said now")
    ends("a crowd")
# Their sentence is not finished, and the computer holds the microphone open through the pause, by a chief.heard with `hold` every quarter of a second. That is no word: the ear
# must not learn from it that whoever talks beside them is them. So nobody goes on but they, and their next pause is found again.
for goes_on in (True, False):
    boot("a hold")
    check(say(1000, 232, answer=False, ms=600), "Chief asks")
    hear(1900, 6000)
    hear(6000, 7000, SAID, 6000)
    sim.rx(7000, [dict(t="chief.heard")])
    hear(7000, 8000, SAID, 6000)
    sim.rx(8000, [dict(t="chief.heard")])
    hear(8000, 8700)
    told = hushes()
    check(mic() and told[-1:] == ["pause"], f"they stop to think: {told}")
    for at in range(8700, 12700, 250):
        sim.rx(at, [dict(t="chief.heard", hold=True)])
        hear(at, at + 250)
    check(mic() and light() == "listens" and not count("voice.end") and hushes() == told, f"for four seconds it stays open, and nobody goes on: {hushes()}")
    if goes_on:
        hear(12700, 14700, SAID, 12700)
        check(mic() and hushes()[len(told):][:1] == ["resume"], f"now they do: {hushes()}")
        sim.rx(14700, [dict(t="chief.heard")])
        hear(14700, 16100)
        check(not mic() and hushes()[-1] == "pause" and count("voice.end") == 1, f"and the pause after it ends what they say: {hushes()}")
    else:
        sim.rx(12700, [dict(t="chief.heard", over=True)])
        sim.cmd({"at": 12720})
        check(not mic() and light() == "thinks" and count("voice.end") == 1, "or the computer has waited long enough, and it is over at once")
    ends("a hold")
boot("a hold with no word before it")
press(1000)
sim.rx(1500, [dict(t="chief.heard", hold=True)])
sound(1500, 5000, 0)
check(mic() and not count("voice.end") and "nothing" in ops(), f"it is of a recording before: nobody has said a word in this one: {ops()}")
ends("a hold with no word before it")
# The computer is quick: it tells of the first word 100 to 300 ms after it was said. The pause is counted from what the ear heard last of
# them all the same, a low word after the first one too; with others around, what is not half as loud is theirs, not a word.
QUIET = voices(9, 2, 60, who=2)
def closes(name, room, told, *words):   # [words]: from, to, how loud. After how long without them it is over
    boot(name)
    press(1000)
    since, clip = words[0][0], [0.0] * 32000
    for n, (start, end, rms) in enumerate(words):
        one = voices(20 + n, (end - start) / 1000, rms)
        clip[(start - since) * 16:(start - since) * 16 + len(one)] = one
    hear(1100, told, clip, since, room)
    sim.rx(told, [dict(t="chief.heard")])
    at = told
    while mic() and at < 15000:
        hear(at, at + 20, clip, since, room)
        at += 20
    check(count("voice.end") == 1, f"{name}: it is over by a pause")
    ends(name)
    return at - max(end for _, end, rms in words)
for late in (100, 200, 300):
    alone = closes("a quick word", QUIET, 2400 + late, (2000, 2400, 3000))
    check(1000 <= alone <= 1250, f"a word told {late} ms after it: their whole pause, and no more: {alone}")
    low = closes("a quick word and a low one", QUIET, 2680 + late, (2000, 2400, 3000), (2480, 2680, 900))
    check(1000 <= low <= 1250, f"a low word after it, {late} ms before the first is told: {low}")
# After five seconds of others around the ear knows that they are there. One of them, nearer, goes on after the words.
OTHERS = [x * .5 + y for x, y in zip(CROWD, voices(12, 6, 1000))]
for told, *words in ((7600, (7000, 7400, 3150)), (8080, (7000, 7400, 3150), (7480, 7680, 2200))):
    near = closes("a quick word with others near", OTHERS, told, *words)
    check(1000 <= near <= 1200, f"others hold nothing open: {near}")
# Half a minute in that room, with a breath of 0.8 s every three seconds: nobody is cut off.
boot("a long speech")
press(1000)
LONG, at = voices(6, 6.2, 3150, speaks=lambda t: t % 3.1 < 2.3) * 6, 1100
for gap in (1000, 1300, 2300) * 7:
    hear(at, at + gap, LONG, 1100)
    at += gap
    sim.rx(at, [dict(t="chief.heard")])
    if not mic(): break
check(at > 31000 and mic() and count("voice.end") == 0, f"who speaks for half a minute is heard to the end: {at}")
hear(at, at + 1700)
sim.rx(at + 1700, [dict(t="chief.heard", over=True)])
sim.cmd({"at": at + 1750})
check(not mic() and count("voice.end") == 1, "and then it is over")
ends("a long speech")
# One tap there, with words said and without: nothing opens the microphone again but an answer.
for said in (False, True):
    for answered in (False, True):
        boot("a tap in the crowd")
        press(1000)
        hear(1100, 3000)
        if said:
            hear(3000, 4000, SAID, 3000)
            sim.rx(4000, [dict(t="chief.heard")])
            hear(4000, 5000, SAID, 3000)
        press(5000)
        check(not mic() and light() == "thinks" and [m.get("op", m["t"]) for m in sim.sent if m["t"] == "voice.end" or m.get("op") == "last"] == ["last", "voice.end"], "it is sent, and the microphone is shut")
        heard(5300)
        if answered:
            check(say(5500, 232, answer=True, ms=400), "an answer")
        else:
            sim.rx(5500, [dict(t="chief.end", renews=said)])
        hear(6300, 9000)
        check(mic() == talk() == answered and overs() == ([] if answered else ["tap"]) and count("voice.begin") == 1 + answered, f"only an answer opens it: said {said}, answered {answered}: {overs()}, {count('voice.begin')}")
        ends("a tap in the crowd")

# What comes of a tap in that room (2026-12-29: they tapped three times to make it stop). The computer knows that it was one: an
# answer that asks nothing ends the talk, and nobody listens after it; one that asks goes on; and nothing said to it is the end too.
for tapped in ("as they speak", "just after a pause"):
    for answer in ("ends", "asks", "nothing"):
        boot("a tap that stops it")
        press(1000)
        hear(1100, 3000)
        hear(3000, 4000, SAID, 3000)
        sim.rx(4000, [dict(t="chief.heard")])
        hear(4000, 4600, SAID, 3000)
        if tapped == "just after a pause":
            hear(4600, 5000, SAID, 3000)
            sim.rx(5000, [dict(t="chief.heard")])
            sim.rx(5010, [dict(t="chief.heard", over=True)])
            sim.cmd({"at": 5100})
            check(not mic() and light() == "thinks" and not lasts(), "their pause ended it")
        press(5600)
        case = f"a tap {tapped}, and the answer {answer}: "
        check(not mic() and light() == "thinks" and lasts() == ["tap"], case + f"the computer knows that it was a tap: {lasts()}")
        heard(5900)
        if answer == "nothing":
            sim.rx(6100, [dict(t="chief.end")])
            sim.cmd({"at": 6200})
        else:
            check(say(6100, 233, answer=True, ends=answer == "ends", ms=400), case + "it is said")
            sim.cmd({"at": 6400})
            check(light() == "speaks", case + "as he speaks")
            sim.cmd({"at": 7100})
        if answer == "asks":
            check(mic() and talk() and not overs(), case + "he listens for theirs")
        else:
            check(not mic() and not talk() and light() == "rests" and overs() == [{"ends": "end", "nothing": "tap"}[answer]], case + f"the light rests: {light()} {overs()}")
            hear(7200, 12000)
            check(not mic() and count("voice.begin") == 1 and light() == "rests", case + "and nobody listens from then on")
        ends(case)

# And at whatever moment the finger comes down, where others speak in turns: while they talk, as a pause
# ends that, while the computer looks for a word, and as the microphone is about to open again.
boot("a tap stops it")
t = 1000
for after in (*range(800, 2100, 200), *range(2100, 2800, 20), *range(2800, 4400, 200)):
    press(t)
    sim.rx(t + 90, [dict(t="ping")])
    done, last, answered, due, at = len(overs()), ops().count("last"), count("voice.end"), None, t + 100
    while at < t + 7000:
        if at <= t + after < at + 20:
            press(t + after)
            at = t + after + 100
            opened, thought = count("voice.begin"), light() == "thinks"
        sound(at, at + 20, 4000 if (at - t) % 2600 < 1000 else 0)
        at += 20
        if count("voice.end") > answered:
            answered += 1
            heard(at)
            due = at + 300
        if due and at >= due:   # the computer opens the microphone again, as it made out no word
            sim.rx(at, [dict(t="chief.end")])
            due = None
    check(overs()[done:] == ["tap"] and count("voice.begin") == opened and not mic(), f"a tap {after} ms into it: {overs()[done:]}, {count('voice.begin') - opened} more recordings")
    check(ops().count("last") == last + thought, f"a tap {after} ms into it: the computer knows that no microphone waits for it")
    if after < 2000:
        said = [m.get("op", m["t"]) for m in sim.sent if m["t"] == "voice.end" or m.get("op") == "last"]
        check(said[-2:] == ["last", "voice.end"], f"a tap {after} ms into it: and does before that recording's end")
    t += 8000
# Twice, as people do: the second tap was meant to end it as well, and begins nothing.
for gap in (150, 250, 330):
    press(t)
    sim.rx(t + 95, [dict(t="ping")])
    done = len(overs())
    press(t + 1500)
    press(t + 1590 + gap)
    sim.cmd({"at": t + 3000})
    check(not mic() and not talk() and overs()[done:] == ["tap"], f"a second tap {gap} ms after it: {overs()[done:]}")
    t += 4000
# What was said until then is answered, and after an answer it listens as ever.
press(t)
sound(t + 200, t + 900, 4000)
press(t + 1000)
check(not mic() and light() == "thinks" and sent("voice.end")[-1]["heard"], "what they said is on its way")
heard(t + 1300)
check(say(t + 1500, 240, answer=True, ms=400), "an answer")
sim.cmd({"at": t + 2500})
done = len(overs())
check(mic() and talk(), "and it listens")
end = turn(t + 2600)
sim.rx(end + 200, [dict(t="chief.end")])
sim.cmd({"at": end + 600})
check(mic() and talk() and len(overs()) == done, "that tap is forgotten")
ends("a tap stops it")

# A think nobody answers, and the longest one that somebody does.
boot("think")
press(1000)
t = turn(1200)
wait(t, 60500)
check(light() == "thinks", "it thinks for a minute")
wait(60500, 64000)
check(light() == "rests" and overs() == ["silence"], "and then the talk is over")
press(64500)
t = turn(64700)
wait(t, t + 40000)
check(say(t + 40100, 50, answer=True), "an answer after forty seconds")
sim.cmd({"at": t + 40700})
check(mic(), "goes on as any other")
ends("the think")

# The bytes of a clip: every frame is answered with what is held, which is where the next one starts.
boot("bytes")
sim.rx(900, [dict(t="chief.say", id=80, answer=False, ends=True)])
check(pcm(1000, 81, 0, 320) == -1, "another clip's bytes")
check(pcm(1010, 80, 0, 4096) == 4096, "the first frame")
check(pcm(1020, 80, 0, 4096) == 4096, "sent twice")
check(pcm(1030, 80, 8192, 4096, last=True) == 4096, "one was lost: go on from there")
sim.rx(1035, [dict(t="chief.say", id=80, answer=False, ends=True)])
check(pcm(1040, 80, 4096, 4096) == 8192, "a chief.say told twice keeps what is held")
check(pcm(1060, 80, 8192, 4096, last=True) == 12288, "the last frame")
check(pcm(1070, 80, 8192, 4096, last=True) == 12288, "sent twice while it plays")
sim.cmd({"at": 1600})
check(played() == [(80, True)] and pcm(1700, 80, 8192, 4096, last=True) == 12288, "and after it")
sim.cmd({"at": 1900})
check(played() == [(80, True)], "told once")
sim.rx(1950, [dict(t="chief.say", id=80, answer=False, ends=True)])
check(pcm(1960, 80, 0, 640, last=True) == 12288, "a clip that is over is not begun again")
sim.rx(2000, [dict(t="chief.gone"), *READY, dict(t="chief.say", id=80, answer=False, ends=True)])
check(pcm(2010, 80, 0, 640, last=True) == 640, "a Chief that started again counts its clips again")
sim.cmd({"at": 2300})
check(played() == [(80, True)] * 2, "and is heard")
for what, args in (("no id", (0, 0, 320, 320)), ("an odd length", (83, 0, 0, 321)), ("an odd offset", (83, 1, 0, 320)), ("an odd total", (83, 0, 321, 321)),
                   ("a total that is not its end", (83, 0, 640, 320)), ("one before it", (83, 640, 320, 320)), ("more than 16 s", (83, 512000, 0, 2)),
                   ("far more", (83, 4294967294, 0, 2)), ("nothing, and no total", (83, 0, 0, 0))):
    sim.rx(2400, [dict(t="chief.say", id=83, answer=False, ends=True)])
    check(raw_pcm(2410, *args) == -1, "refused: " + what)
for bad in (dict(id=0), dict(id=-4), dict(id="84"), dict(), dict(id=1.5)):
    sim.rx(2500, [dict(t="chief.say", answer=False, ends=True, **bad)])
check(say(2600, 84, ends=True, ms=16000), "16 s, the longest")
wait(2700, 18000)
check(light() == "speaks", "are heard")
wait(18000, 18800)
check(played()[-1] == (84, True), "to their end")
sim.rx(19000, [dict(t="settings.set", muted=False), dict(t="agents.begin"), RING[0], dict(t="agents.end", total=1), dict(t="turn.started", agentId=RING[0]["id"]),
               dict(t="turn.error", agentId=RING[0]["id"], message="Tests failed")])
check(say(19100, 85, ends=True, ms=400), "a clip whose last byte lands in a chime")
check(light() == "rests", "waits for the chime")
sim.cmd({"at": 19600})
check(light() == "speaks", "then speaks")
sim.cmd({"at": 20000})
check(played()[-1] == (85, True), "whole")
ends("bytes")

# Chief begins with its first sentence: the rest comes while it speaks, and the last thing told is that this was all, and
# whether the microphone opens after it.
boot("pieces")
press(1000)
sound(1200, 1700, 4000)
press(1800)
heard(2000)
sim.rx(2100, [dict(t="chief.say", id=90, answer=True, ends=True)])
check(add(2110, 90, 0, 240, last=False), "the first of it")
sim.cmd({"at": 2150})
check(light() == "thinks", "too little in hand to begin")
check(add(2200, 90, 7680, 10, last=False), "a quarter of a second")
sim.cmd({"at": 2270})
check(light() == "thinks", "more may come: with half a second in hand a frame that is lost is mended unheard")
sim.cmd({"at": 2480})
check(light() == "speaks" and not played(), "none did: it speaks, its length not known")
check(add(2500, 90, 8000, 1000, last=False), "more comes as it speaks")
wait(2500, 3300)
check(light() == "speaks" and count("voice.begin") == 1, "without a stop")
sim.rx(3310, [dict(t="chief.say", id=90, answer=True, ends=False)])
check(pcm(3320, 90, 40000, 0, last=True) == 40000 and pcm(3330, 90, 40000, 0, last=True) == 40000, "that was all, said with no sound, and once more")
check(light() == "speaks" and not played(), "what is in hand is still spoken")
sim.cmd({"at": 3830})
check(played() == [(90, True)], "to its end, once")
sim.cmd({"at": 4010})
check(mic() and count("voice.begin") == 2, "and the microphone opens")
press(4400)
check(not talk(), "a tap, and it is over")
check(say(5000, 91, ms=100), "a clip shorter than that")
sim.cmd({"at": 5050})
check(light() == "speaks", "begins with its last frame")
sim.cmd({"at": 5200})
check(played()[-1] == (91, True), "and is heard")
wordless("in pieces")
ends("in pieces")

# The next sentence is late, as from a slow model after "One moment.": the light thinks, and a tap still stops him. After 25
# seconds the clip is over, and it is their turn.
boot("dry")
sim.rx(1000, [dict(t="chief.say", id=92, answer=False, ends=True)])
check(add(1010, 92, 0, 600, last=False), "one moment")
sim.cmd({"at": 1300})
check(light() == "speaks", "is spoken")
wait(1400, 1950)
check(light() == "speaks", "a breath between two sentences is no think")
wait(1950, 24000)
check(light() == "thinks" and not mic() and not played() and talk(), "nothing more comes: the light thinks, in the middle of the clip")
sim.rx(24100, [dict(t="chief.say", id=92, answer=False, ends=False)])
check(add(24110, 92, 19200, 400, last=False), "the answer, after 22 seconds")
sim.cmd({"at": 24250})
check(light() == "speaks" and not played(), "he goes on")
wait(24300, 49000)
check(light() == "thinks" and not played(), "and thinks again, as long")
wait(49000, 50000)
check(played() == [(92, False)] and mic(), "25 seconds: over, not heard to its end, and it listens")
check(pcm(50100, 92, 32000, 640) == -1 and pcm(50110, 92, 32000, 0, last=True) == -1, "what still comes of it is refused")
sim.rx(50120, [dict(t="chief.say", id=92, answer=False, ends=True)])
check(pcm(50130, 92, 32000, 640) == -1 and mic(), "also when it is announced again")
press(51000)
sim.rx(52000, [dict(t="chief.say", id=93, answer=False, ends=False)])
check(add(52010, 93, 0, 300, last=False), "another")
wait(52100, 53500)
check(light() == "thinks", "which waits")
press(53500)
sim.cmd({"at": 53750})
check(ops()[-1] == "stop" and mic() and pcm(53800, 93, 9600, 640) == -1, "a tap while it waits stops him: the rest is refused, and the microphone is theirs")
check(played()[-1] == (93, False), "and told so")
press(54500)
sim.rx(55000, [dict(t="chief.say", id=94, answer=False, ends=False)])
check(add(55010, 94, 0, 300, last=False) and add(55100, 94, 9600, 1000, last=False), "a long one")
press(55400)
sim.cmd({"at": 55700})
check(ops()[-1] == "stop" and mic() and pcm(55710, 94, 41600, 640) == -1, "a press in the middle of it: he stops, and the rest is refused")
press(57000)
check(light() == "rests" and not talk(), "and the next one ends the talk")
sim.rx(58600, [dict(t="chief.say", id=95, answer=False, ends=False)])
check(add(58610, 95, 0, 100, last=False), "a tenth of a second, and then nothing")
wait(58700, 83000)
check(played()[-1] == (94, False), "is waited for as long")
wait(83000, 84000)
check(played()[-1] == (95, False) and light() == "rests" and not talk(), "no word was heard, and no talk began")
press(84500)
sound(84700, 85200, 4000)
press(85300)
heard(85500)
sim.rx(85600, [dict(t="chief.say", id=96, answer=True, ends=False)])
check(add(85610, 96, 0, 100, last=False) and light() == "thinks", "an answer that never comes")
wait(85700, 111000)
check(played()[-1] == (96, False) and not mic() and overs()[-1] == "tap", "is not waited for either: they had closed the microphone")
wordless("dry")
ends("dry")

# One more thing, in pieces, while the open microphone has heard nothing.
boot("more-in-pieces")
check(say(1000, 97), "Chief says one thing")
sim.cmd({"at": 1600})
check(mic(), "it listens")
sim.rx(3000, [dict(t="chief.say", id=98, answer=False, ends=False)])
check(add(3010, 98, 0, 200, last=False) and mic(), "the first of it comes, the microphone still theirs")
check(add(3100, 98, 6400, 200, last=False), "enough to begin")
sim.cmd({"at": 3500})
check(light() == "speaks" and not mic() and count("voice.abort") == 1, "the empty recording is dropped, and it is said")
check(pcm(3510, 98, 12800, 3200, last=True) == 16000, "its last")
sim.cmd({"at": 4300})
check(played()[-1] == (98, True) and mic() and count("voice.begin") == 2, "then it listens again")
wordless("more in pieces")
ends("more in pieces")

# He has one more thing, but its sound never comes, and they are speaking by then: not a word of theirs is lost.
boot("theirs")
check(say(1000, 99), "Chief says one thing")
sim.cmd({"at": 1600})
sim.rx(2000, [dict(t="chief.say", id=100, answer=False, ends=False)])
check(add(2010, 100, 0, 100, last=False) and mic(), "a tenth of a second of the next, and then nothing")
wait(2100, 26000)
check(not talk(), "nobody spoke for twenty seconds")
check(say(30000, 101), "again")
sim.cmd({"at": 30600})
sim.rx(31000, [dict(t="chief.say", id=102, answer=False, ends=False)])
check(add(31010, 102, 0, 100, last=False), "a tenth of a second")
wait(31100, 48000)
for at in range(48000, 57500, 500):
    sound(at, at + 500, 4000)
    sim.rx(at + 495, [dict(t="chief.heard")])   # the computer makes out their words
check(mic() and talk() and count("voice.abort") == 1, "they speak as it is given up")
sound(57500, 58700, 0)
check(count("voice.end") == 1 and light() == "thinks", "and are heard to the end")
ends("theirs")

# One clip has just ended as the next is announced: what came of the first is still told, once, and before the second.
boot("at once")
check(say(1000, 110, ms=300), "one")
for at in range(1280, 1400):   # to the very millisecond of its end
    if not sim.cmd({"at": at}).get("tx"): continue
    break
sim.rx(1420, [dict(t="chief.say", id=111, answer=False, ends=True)])
check(add(1430, 111, 0, 300), "the next")
sim.cmd({"at": 2200})
check(played() == [(110, True), (111, True)] and overs() == ["end"], f"both are told: {played()}")
ends("at once")

# The voice needs 300 ms for its first sound. They look at another screen while it speaks, and it speaks on.
boot("late", dict(t="agents.begin"), *RING, dict(t="agents.end", total=len(RING), tab="desk-1"), dict(t="chief.keys", ids=[a["id"] for a in RING]))
press(1000)
sound(1200, 1700, 4000)
press(1800)
heard(2000)
sim.rx(2100, [dict(t="chief.say", id=100, answer=True, ends=False)])
wait(2110, 2390)
check(light() == "thinks" and not played(), "announced, and no sound yet: it still thinks")
check(add(2400, 100, 0, 500, last=False), "the first half of a second")
sim.cmd({"at": 2410})
check(light() == "speaks", "is spoken at once")
check(add(2600, 100, 16000, 1750, last=False), "the rest of the sentence")
slide(2800, True)
check(page() == "live" and light() == "speaks" and not played(), "a swipe to Live does not cut him off")
slide(3100, False)
slide(3300, False)
check(page() == "decisions" and light() == "speaks", "nor one to DECISIONS")
check(not sim.hit("chief"), "where nothing is his to touch")
sim.cmd({"at": 3600, "button": "press"})
check(page() == "chief" and light() == "speaks" and ops()[-1] != "stop", "the side button is the way back to the light, and only that")
press(3800)
sim.cmd({"at": 4100})
check(ops()[-1] == "stop" and mic() and pcm(4150, 100, 72000, 640) == -1, "where a tap cuts him off, and he listens")
ends("late")

# DECISIONS | LIGHT | LIVE. The person's swipe changes the screen, and the side button; nothing else does.
boot("screens", dict(t="agents.begin"), *RING, dict(t="agents.end", total=len(RING), tab="desk-1"), dict(t="chief.light", waiting=2), listing(rows_of(2)))
check(page() == "chief", "it starts on the light")
slide(1000, False)
check(page() == "decisions", "a finger that goes right brings what lies left")
slide(1300, False)
check(page() == "decisions", "and there is no more on that side")
slide(1600, True)
slide(1900, True)
check(page() == "live", "Live is two swipes away from there")
slide(2200, True)
check(page() == "live", "and the last on its side")
check(not sim.hit("chief"), "with no light there")
slide(2500, False)
slide(2800, False)
check(page() == "decisions" and not sim.hit("chief"), "nor here")
sim.cmd({"at": 3300, "button": "press"})
check(page() == "chief", "the side button is the light")
ends("the screens")

# All talk is on the light. One that begins on another screen brings it, and when it is over the glass goes back there, as that
# screen was: however the talk ends.
def green(): return light() == "rests" and colour() == "green"
def on_light(): return page() in ("chief", "listen")   # its microphone shut, or open
def begins(where, ms=600):   # Chief begins while they look at a screen they have scrolled; what it shows
    global back
    boot(f"back-to-{where}", dict(t="agents.begin"), *RING, dict(t="agents.end", total=len(RING), tab="desk-1"), listing(rows_of(9)))
    slide(1000, where == "live")
    scroll(1500, 560, 300)
    sim.cmd({"at": 3000})
    check(page() == where and not sim.hit("chief"), where)
    back = [(h["action"], h["id"], h["x"], h["y"]) for h in sim.screen()["hits"]]
    check(say(3300, 200, ms=ms), "Chief begins")
    sim.cmd({"at": 3500})
    check(page() == "chief" and light() == "speaks" and colour() == "blue", "and the light is there as he does")


def went_back(t, where, how):
    sim.cmd({"at": t})
    check(page() == where and not talk() and not sim.hit("chief"), f"{how}: back at {where}, and not at {page()}")
    check([(h["action"], h["id"], h["x"], h["y"]) for h in sim.screen()["hits"]] == back, f"{how}: which is as it was")
    ends(f"back by {how}")


for where in ("decisions", "live"):
    begins(where)
    wait(3500, 23900)
    check(mic() and on_light(), "for the whole of their time the light stays")
    wait(23900, 24500)
    check(overs() == ["silence"] and page() == "chief" and not mic(), "the green fades first")
    went_back(25200, where, "silence")

    begins(where)
    sim.cmd({"at": 5000})
    press(5200)
    went_back(6100, where, "a tap")

    begins(where)
    sim.cmd({"at": 4300})
    check(say(5000, 201, ends=True, ms=600), "a goodbye")
    sim.cmd({"at": 5300})
    check(page() == "chief" and light() == "speaks", "is said on the light")
    went_back(6000, where, "a goodbye")

    begins(where)
    sound(4400, 4900, 4000)
    sound(4900, 6100, 0)
    heard(6200)
    sim.rx(6300, [dict(t="chief.sent", id="d77"), dict(t="chief.over")])
    sim.cmd({"at": 6500})
    check(page() == "chief" and green(), "an agent took it: the green flies up")
    went_back(7400, where, "what was sent")

    begins(where)
    sim.rx(5000, [dict(t="chief.over")])
    went_back(5900, where, "another Pro")
    begins(where)
    sim.cmd({"at": 4000, "button": "hold"})
    sim.cmd({"at": 5000})
    check(sim.screen()["dark"] and not talk(), "dark in the middle of it")
    press(6000)
    went_back(6200, where, "sleep")

    begins(where)
    sim.cmd({"at": 4000, "button": "press"})
    went_back(4900, where, "the side button")

    begins(where)
    sim.cmd({"at": 4000, "host": False})
    sim.cmd({"at": 5500})
    check(page() == where, "the cable out in the middle: back too")
    ends("back by the cable")

    # His microphone is open on the light alone. They leave as it listens: that shuts it, and with nothing said the talk is over.
    here = "live" if where == "decisions" else "decisions"
    begins(where)
    sim.cmd({"at": 4500})
    check(mic(), "it listens")
    slide(4600, where == "decisions")
    check(page() == here and not mic() and not talk() and overs() == ["tap"] and count("voice.abort") == 1, f"away to {here}, and nobody listens there")
    sim.cmd({"at": 6300})
    check(page() == here and count("voice.begin") == 1, "nor does it open again, or take them back")
    ends("away")

    begins(where)   # with something said: that is sent, and answered where they are
    sim.cmd({"at": 4400})
    sound(4410, 5000, 4000)
    slide(5010, where == "decisions")
    check(page() == here and not mic() and light() == "thinks" and [m.get("op", m["t"]) for m in sim.sent[-2:]] == ["last", "voice.end"] and sent("voice.end")[-1]["heard"], "what they said until then goes to him")
    heard(5400)
    check(say(5500, 202, answer=True, ms=600) and talk(), "he answers")
    sim.cmd({"at": 5700})
    check(page() == here and light() == "speaks" and not sim.hit("chief"), "where they are, with no sign of him")
    sim.cmd({"at": 7500})
    check(page() == here and played()[-1] == (202, True) and overs() == ["tap"] and count("voice.begin") == 1 and not mic() and not talk(), "to its end, and that is the end of the talk")
    ends("away with something said")

    begins(where)   # with something said that gets no answer
    sim.cmd({"at": 4400})
    sound(4410, 5000, 4000)
    slide(5010, where == "decisions")
    heard(5400)
    sim.rx(5500, [dict(t="chief.end", renews=True)])
    sim.cmd({"at": 6500})
    check(page() == here and not mic() and not talk() and overs() == ["tap"], "nothing said to it: over")
    ends("away and no answer")

    begins(where, 1500)   # they leave as he speaks
    slide(3900, where == "decisions")
    check(page() == here and light() == "speaks", "he goes on")
    sim.cmd({"at": 5800})
    check(page() == here and played() == [(200, True)] and overs() == ["tap"] and not count("voice.begin"), "to his last word, and no microphone opens")
    ends("away as he speaks")

    begins(where, 1500)   # and are back before he is done
    slide(3900, where == "decisions")
    sim.cmd({"at": 4300, "button": "press"})
    check(page() == "chief" and light() == "speaks", "back at the light")
    sim.cmd({"at": 5400})
    check(mic() and talk() and not overs(), "where he listens after it, as ever")
    sim.rx(6000, [dict(t="chief.over")])
    wait(6100, 7600)
    check(page() == "chief", "and where they stay, as they went there")
    ends("away and back")

# A finger on its way to a tile as the light comes, or to the light as it goes, is for nobody.
begins("live")
sim.cmd({"at": 3700, "touch": [[1, 360, 330, 3620], [0, 360, 330, 3700]]})
check(light() == "speaks" and ops()[-1] != "stop", "it was meant for a tile, and does not cut him off")
press(5000)
sim.cmd({"at": 5750})
check(page() == "live" and overs() == ["tap"], "over")
tile = sim.hit("follow")
sim.tap(5800, tile)
sim.cmd({"at": 6000})
check(count("voice.begin") == 1 and not mic(), "it was meant for the light, and begins no note")
sim.tap(6400, tile)
check(mic() and sent("voice.begin")[-1]["agentId"] == tile["id"] and page() == "live", "the next one does, on Live")
ends("a finger on its way")

# DECISIONS: a list to pick from.
boot("decisions", dict(t="chief.light", waiting=3), listing([dict(r, **({"urgent": True} if i == 0 else {})) for i, r in enumerate(rows_of(3))]))
slide(900, False)
def rows(): return [(r["id"], r["y"]) for r in sim.screen()["rows"]]
def row(t, i, ms=80):   # a tap on the i-th place of the list
    sim.cmd({"at": t + ms, "touch": [[1, 300, 84 + 192 * i + 50, t], [0, 300, 84 + 192 * i + 50, t + ms]]})
check(rows() == [("d0", 0), ("d1", 192), ("d2", 384)], "three rows, the most pressing first")
check(texts(sim.screen()) == [w for i in range(3) for w in (f"Agent {i}", TOPICS[i])] + ["Decisions"], "each its agent and its topic, under the title, and no other word")
check([(h["id"], h["w"]) for h in sim.screen()["hits"] if h["action"] == "decision"] == [("d0", 672), ("d1", 672), ("d2", 672)], "wide enough for a thumb")
capture("05-decisions")
row(1200, 1)
check(ops()[-1] == "next" and sent("chief.control")[-1]["decision"] == "d1" and light() == "thinks" and page() == "chief", "a tap asks for that one, on the light")
check(not count("voice.begin"), "it is Chief's turn")
slide(1700, False)
check(page() == "decisions" and sim.screen()["lit"] == "d1" and not sim.hit("chief"), "they may go back to the list: its row is lit")
capture("06-lit")
sim.cmd({"at": 1902, "button": "press"})
check(say(1905, 110, answer=True, about="d1", ms=60), "Chief tells it")
sim.cmd({"at": 2195})
check(mic() and on_light() and sim.screen()["lit"] == "d1", "and listens, on the light")
sound(2200, 2700, 4000)
sound(2700, 3900, 0)
heard(4000)
slide(4060, False)
sim.rx(4300, [dict(t="chief.sent", id="d1")])
sim.cmd({"at": 4400})
check([r["green"] for r in sim.screen()["rows"]] == [False, True, False] and not [h for h in sim.screen()["hits"] if h["id"] == "d1"], "an agent took what they decided: it is green, and nobody's to tap")
capture("07-green")
sim.rx(4500, [dict(t="chief.light", waiting=2), listing([r for r in rows_of(3) if r["id"] != "d1"])])
sim.cmd({"at": 5100})
check(rows() == [("d0", 0), ("d1", 192), ("d2", 384)], "for nine tenths of a second, though the list is without it")
check(say(5250, 111, answer=True, about="d2", ms=900), "he goes on with the next")
sim.cmd({"at": 5300})
check([r[0] for r in rows()] == ["d0", "d2"] and 192 < rows()[1][1] <= 384, "then it goes, and those under it slide up")
sim.cmd({"at": 5700})
check(rows() == [("d0", 0), ("d2", 192)] and sim.screen()["lit"] == "d2" and light() == "speaks" and page() == "decisions", "to its place, and the one he tells is lit")
sim.cmd({"at": 6600})
check(not mic() and overs() == ["tap"] and page() == "decisions" and not sim.screen()["lit"], "he has said it, and they did not come back to the light: that was the talk")
row(6700, 0)
check(sent("chief.control")[-1] == dict(t="chief.control", op="next", decision="d0") and page() == "chief" and light() == "thinks", "a tap on another begins one with that")
slide(7250, False)
row(7500, 0)
check(ops()[-2:] == ["next", "next"] and light() == "thinks", "or has it said again")
press(8300)
sim.cmd({"at": 8450})
check(overs() == ["tap", "tap"] and light() == "rests" and page() == "decisions" and not sim.screen()["lit"], "a tap on the light while it thinks ends the talk: back at the list, and the row is out")
sim.rx(8500, [listing([], 0), dict(t="chief.light", waiting=0)])
sim.cmd({"at": 9000})
check(not rows() and texts(sim.screen()) == ["Well done", "No outstanding decisions", "Decisions"], "nothing waits, and it says so")
capture("08-none")
ends("decisions")

# What Chief does with them stands at the top right, one word, and a tap anywhere in that corner goes to the next.
def mode(): return texts(sim.screen())[-1] if texts(sim.screen())[-1] != "Decisions" else ""
def corner(t, x=560, y=40, ms=80): sim.cmd({"at": t + ms, "touch": [[1, x, y, t], [0, x, y, t + ms]]})
def told(): return [m["mode"] for m in sent("chief.control") if m["op"] == "mode"]
boot("mode", listing(rows_of(3)))
slide(900, False)
corner(1200)
check(mode() == "" and not sim.hit("mode") and not told(), "a computer that tells no mode: no word, and nothing to touch")
sim.rx(1500, [listing(rows_of(3), mode="advice")])
sim.cmd({"at": 1600})
check(texts(sim.screen())[-2:] == ["Decisions", "Advice"], "the word, on the line of the title")
check([(h["x"], h["y"], h["w"], h["h"]) for h in sim.screen()["hits"] if h["action"] == "mode"] == [(360, 0, 360, 84)], "its whole corner is there for a thumb")
capture("09-advice")
seen = ops().count("next")
corner(2000, 714, 5)
check(mode() == "Auto" and told() == ["auto"] and sent("chief.control")[-1] == dict(t="chief.control", op="mode", mode="auto"), "a tap in the very corner: the next, at once, and by its name")
capture("10-auto")
corner(2200)
check(mode() == "Auto" and told() == ["auto"], "twice by habit is once: nobody comes past a mode and does not know it")
sim.rx(2350, [listing(rows_of(4), mode="advice")])
sim.cmd({"at": 2400})
check(mode() == "Auto" and len(rows()) == 4, "a list that was on its way has the old one: the rows count, and that does not")
corner(2640, 370, 80)
check(mode() == "Ask" and told() == ["auto", "ask"], "they read it and tap again: on from what they saw")
sim.rx(2750, [listing(rows_of(4), mode="auto")])
sim.cmd({"at": 2800})
check(mode() == "Ask", "nor does the answer to the first tap turn it back")
sim.rx(2900, [listing(rows_of(4), mode="ask")])
capture("11-ask")
corner(3200)
check(mode() == "Advice" and told()[-1] == "advice", "after Ask comes Advice again")
sim.rx(3300, [listing(rows_of(4), mode="advice")])
sim.rx(3500, [listing(rows_of(4), mode="auto")])
sim.cmd({"at": 3550})
check(mode() == "Auto", "changed by voice, or at another Pro: it is there at once")
sim.cmd({"at": 3650, "touch": [[1, 560, 40, 3650]]})
sim.rx(3680, [listing(rows_of(4), mode="advice")])
sim.cmd({"at": 3740, "touch": [[0, 560, 40, 3740]]})
check(mode() == "Ask" and told()[-1] == "ask", "a list that changes it under the finger: on from the one they saw")
sim.rx(3800, [listing(rows_of(4), mode="ask")])
sim.rx(3900, [listing(rows_of(4), mode="auto")])
corner(4150)
check(mode() == "Ask" and len(told()) == 5, "a tap the computer never answers")
sim.cmd({"at": 6900})
check(mode() == "Ask", "stands for three seconds")
sim.cmd({"at": 7300})
check(mode() == "Auto", "then what the computer says does")
sim.cmd({"at": 7800, "touch": [[1, 700, 40, 7600], [1, 560, 42, 7640], [1, 380, 44, 7680], [0, 300, 44, 7700]]})
check(page() == "chief" and len(told()) == 5, "a stroke that begins there is a stroke")
slide(8200, False)
row(8700, 1)
slide(9300, False)
check(light() == "thinks" and talk(), "a talk goes on beside the list")
corner(9900)
check(mode() == "Ask" and told()[-1] == "ask" and light() == "thinks" and talk() and not overs() and ops().count("next") == seen + 1, "whatever they set meanwhile")
sim.rx(10100, [listing(rows_of(4), mode="ask")])
sim.rx(10200, [dict(t="chief.over"), listing(rows_of(4), mode="turbo")])
sim.cmd({"at": 10300})
check(mode() == "" and not sim.hit("mode"), "one it does not know is none")
sim.rx(10400, [listing(rows_of(12), 14, mode="auto"), listing(rows_of(2, 12), 14, 12, mode="auto")])
sim.cmd({"at": 10500})
check(mode() == "Auto" and len(rows()) == 14, "with a list in two pages too")
sim.rx(10600, [dict(t="chief.gone")])
sim.cmd({"at": 11200})
def word(): return [(r["x"], r["colour"]) for r in sim.screen()["runs"] if r.get("text") == "Auto"]
grey, asked = word(), ops().count("seen")
check(len(grey) == 1, "it stays while Chief is gone")
corner(11300)
sim.cmd({"at": 11450})
check(word() != grey and len(told()) == 6 and ops().count("seen") == asked + 1, "but a tap on it only shakes it, and asks for him")
sim.cmd({"at": 12000})
check(word() == grey, "and it stands again")
sim.rx(12100, [dict(t="chief.ready")])
sim.cmd({"at": 12200})
check(mode() == "Auto" and word()[0][0] == grey[0][0] and word()[0][1] != grey[0][1], "he is back, and it has its colour again")
sim.rx(12300, [listing(rows_of(2))])
sim.cmd({"at": 12400})
check(mode() == "" and len(rows()) == 2, "until a list tells none")
ends("mode")

# What Chief would do stands under the topic, in the option's words behind "Advice:", where Chief may say it. In Ask he may not.
LONG = "The same price as in the US with tax on top of it"
def picks(*of): return [dict(r, **({"pick": p} if p else {})) for r, p in zip(rows_of(3), of)]
def lines():
    runs = sorted((r for r in sim.screen()["runs"] if r.get("text")), key=lambda r: r["y"])   # from the top, as they are read
    return [r["text"] for r in runs if r["text"] not in ("Decisions", "Advice", "Auto", "Ask") and r["text"] not in TOPICS]
boot("pick", listing(picks("Open it now", LONG, ""), mode="advice"))
slide(900, False)
sim.cmd({"at": 1300})
line = lines()
check(line[:3] == ["Agent 0", "Advice: Open it now", "Agent 1"] and line[5:] == ["Agent 2"], f"each its own, and none where there is none yet: {line}")
check(" ".join(line[3:5]) == "Advice: " + LONG, f"a long one is there whole, on two lines: {line[3:5]}")
check(all(r["x"] + r["w"] <= 672 for r in sim.screen()["runs"] if r.get("text") in line[3:5]), "before the end of its card")
capture("12-picks")
corner(1500)
check(mode() == "Auto" and lines() == line, "in Auto too, of what he still brings")
sim.rx(1600, [listing(picks("Open it now", LONG, "On Monday"), mode="auto")])
sim.cmd({"at": 1700})
check(lines() == line + ["Advice: On Monday"], "one that comes later is there with the next list")
corner(2100)
check(mode() == "Ask" and lines() == [f"Agent {i}" for i in range(3)], "a tap to Ask: they are gone with it, before the computer has said a word")
sim.rx(2300, [listing(rows_of(3), mode="ask")])
corner(2700)
check(mode() == "Advice" and lines() == [f"Agent {i}" for i in range(3)], "and back, as the computer tells them")
sim.rx(2800, [listing(picks("Open it now", LONG, "On Monday"), mode="advice")])
sim.cmd({"at": 2900})
check(lines() == line + ["Advice: On Monday"], "again")
sim.rx(3000, [dict(t="chief.sent", id="d1")])
sim.cmd({"at": 3100})
check(lines() == ["Agent 0", "Advice: Open it now", "Agent 1", "Agent 2", "Advice: On Monday"], "not on one that is decided")
sim.rx(3200, [dict(t="chief.gone")])
sim.cmd({"at": 3900})
check(not {"Open it now", line[3], "On Monday"} & set(lines()), "nor while Chief is gone")
ends("pick")

# What comes and goes while they look: nothing moves under a finger, and a tap is for the row they saw.
boot("moving", dict(t="chief.light", waiting=6), listing(rows_of(6)))
slide(900, False)
check([y for _, y in rows()] == [192 * i for i in range(6)] and "3 more" in texts(sim.screen()), "three cards, and how many are below")
sim.cmd({"at": 1500, "touch": [[1, 300, 84 + 192 + 50, 1500]]})
without = [r for r in rows_of(6) if r["id"] != "d0"]
sim.rx(1520, [listing([*rows_of(1, 9), *without])])
sim.cmd({"at": 1900})
check([r[0] for r in rows()] == ["d0", "d1", "d2", "d3", "d4", "d5"], "one went and one came, under a finger: nothing moves")
sim.cmd({"at": 1950, "touch": [[0, 300, 84 + 192 + 50, 1950]]})
check(sent("chief.control")[-1] == dict(t="chief.control", op="next", decision="d1"), "and the tap is for the row it is on")
slide(2450, False)
sim.cmd({"at": 2900})
check([r[0] for r in rows()] == ["d1", "d2", "d3", "d4", "d5", "d9"], "then the one goes, and the new one is at the end")
sim.rx(4000, [dict(t="chief.over")])
row(5000, 0, ms=60)
check(sent("chief.control")[-1]["decision"] == "d1", "at rest a tap is for what is there")
sim.rx(6500, [dict(t="chief.over")])
sim.cmd({"at": 6600})
check(page() == "decisions", "over: back at the list")
sim.rx(7000, [listing([*rows_of(1, 9), *[r for r in without if r["id"] != "d1"]])])
sim.cmd({"at": 7030})
check(rows()[0][0] == "d2" and rows()[0][1] > 60, "d1 went: d2 is on its way up")
row(7060, 1, ms=60)   # they saw d2 there as they reached for it
check(sent("chief.control")[-1]["decision"] == "d2", "a finger that was on its way gets the row it saw")
sim.rx(8500, [dict(t="chief.over")])
wait(8700, 14900)
check([r[0] for r in rows()] == ["d2", "d3", "d4", "d5", "d9"], "the order stays while they are near")
wait(14900, 17500)
check([r[0] for r in rows()] == ["d9", "d2", "d3", "d4", "d5"], "eight seconds untouched: the most pressing first again")
sim.rx(17600, [listing([dict(rows_of(1, 9)[0], topic="A new name"), *rows_of(4, 2)])])
sim.cmd({"at": 17800})
check(texts(sim.screen())[1] == "A new name", "a row takes its new words in place")
slide(18000, True)
sim.rx(18300, [listing(rows_of(5, 20))])
slide(18600, False)
check([r for r in rows()] == [(f"d{20 + i}", 192 * i) for i in range(5)], "at the next visit it is simply the list")
ends("what moves")

# Forty-nine, in pages of twelve, to scroll through by whole rows. A page that is missing or wrong leaves the list as it was.
boot("forty-nine")
all49 = rows_of(49)
slide(900, False)
for at in range(0, 49, 12):
    check(not rows(), "drawn once the last page is there")
    sim.rx(1200 + at * 10, [listing(all49[at:at + 12], 49, at)])
sim.cmd({"at": 1900})
check(len(rows()) == 49 and "46 more" in texts(sim.screen()), "all of them")
sim.cmd({"at": 2200, "touch": [[1, 330, 600, 2000], [1, 330, 430, 2100], [1, 330, 330, 2200]]})
check(rows()[0][1] == -270 and "45 more" in texts(sim.screen()), f"the rows follow the finger: {rows()[0]}")
sim.cmd({"at": 2300, "touch": [[0, 330, 330, 2300]]})
sim.cmd({"at": 2700})
check(rows()[0][1] == -192 and "45 more" in texts(sim.screen()), "and settle on a whole one")
for i in range(16):
    scroll(3000 + 320 * i, 650, 120)
sim.cmd({"at": 8200})
check(rows()[-1] == ("d48", 384) and "more" not in " ".join(texts(sim.screen())), "to the last, where nothing is below")
check(say(8300, 120, about="d3", ms=1500), "Chief speaks about one far up")
slide(8900, False)
check(dict(rows())["d3"] == 0 and sim.screen()["lit"] == "d3", "it is in sight, if they look")
for what, bad in (("a page too early", listing(all49[12:24], 49, 12)), ("fifty", listing(all49[:12], 50)), ("no id", listing([dict(topic="x", agent="y")])),
                  ("a long id", listing([dict(id="x" * 25, topic="x", agent="y")])), ("no topic", listing([dict(id="x", agent="y")])),
                  ("a page of another list", listing(all49[:12], 24)), ("whose total differs", listing(all49[12:24], 30, 12)), ("thirteen", listing(all49[:13], 13)), ("no count", dict(t="chief.list", at=0, items=[])), ("more than it says", listing(all49[:3], 2))):
    sim.rx(9200, [bad])
    sim.cmd({"at": 9300})
    check(len(rows()) == 49, "the list stays: " + what)
viet = dict(id="v", topic="\u0110\u1eb7t ph\u00f2ng kh\u00e1ch s\u1ea1n \u0110\u00e0 N\u1eb5ng cho c\u1ea3 nh\u00e0", agent="k\u1ebf to\u00e1n")
sim.rx(9400, [listing([viet])])
sim.cmd({"at": 10500})
check(len(rows()) == 1 and "\ufffd" not in texts(sim.screen())[1] and texts(sim.screen())[1].startswith("\u0110\u1eb7t ph\u00f2ng"), f"a long topic is cut between letters: {texts(sim.screen())}")
ends("forty-nine")

# The talk goes on at another Pro of theirs: it is over here at once, and nothing is said back.
for state in ("speaking", "listening", "thinking", "resting"):
    boot("over-" + state, listing(rows_of(2)))
    if state != "resting":
        check(say(1000, 130, about="d1", ms=1500 if state == "speaking" else 200), "a clip")
        sim.cmd({"at": 1500})
    if state == "thinking":
        sound(1600, 1900, 4000)
        press(1950)
    sim.rx(2200, [dict(t="chief.over")])
    sim.cmd({"at": 2400})
    check(light() == "rests" and not talk() and not mic() and not sim.screen()["lit"] and not overs(), "over while " + state)
    check(played() == ([] if state == "resting" else [(130, state != "speaking")]) and count("voice.abort") == (state == "listening"), "and what was going on ended with it")
    ends("over elsewhere")
# Also where he ends just then by himself: its end is still to be told, and is not.
boot("over at his goodbye")
for k, late in enumerate(range(-40, 200, 20)):
    t = 1000 + 4000 * k
    sim.rx(t, [dict(t="ping")])
    check(say(t, 500 + k, ends=True, ms=1000), "a goodbye")
    sim.cmd({"at": t + 1000 + late})
    before = len(overs())
    sim.rx(t + 1000 + late, [dict(t="chief.over")])
    sim.cmd({"at": t + 1500})
    check(len(overs()) == before and not talk() and light() == "rests" and played()[-1][0] == 500 + k, f"over {late} ms on, nothing is said back: {overs()[before:]}")
ends("over at his goodbye")

# Many tap twice by habit, and two taps in quick succession began a talk and ended it without a word (2026-12-30). On Chief's screens the
# second is no tap of its own: whatever the light does, two taps lead to what one leads to, on the glass and on the cable.
def nobody(t): sim.rx(t, [FIXTURE[0], dict(t="chief.gone")])
def comes(t): sim.rx(t, [FIXTURE[0], *READY])
def words(t): sound(t, t + 900, 4000)
def pause(t): sound(t, t + 1200, 0)
def dim():
    global sim
    sim = Sim("twice")
    sim.cmd({"at": 0, "host": True})
    sim.cmd({"at": 0})
    return 1000
def tapped_once(*after):   # a talk they began, and what followed; when the next tap comes
    press(1000)
    t = 1200
    for what in after: what(t); t += 1200
    return t
LIGHTS = {   # each: how it comes to it, and what happens so long after the first tap
    "at rest": (lambda: 1000, {}),
    "listens": (tapped_once, {}),
    "listens to their words": (lambda: tapped_once(words) - 290, {}),
    "thinks, just after a pause": (lambda: tapped_once(words, pause) - 100, {}),
    "thinks": (lambda: tapped_once(words, pause) + 1300, {}),
    "speaks": (lambda: say(1000, 70, ms=6000) and 2000, {}),
    "says goodbye": (lambda: say(1000, 71, ends=True, ms=6000) and 2000, {}),
    "waits for the rest of what he says": (lambda: sim.rx(1000, [dict(t="chief.say", id=72, answer=False, ends=False)]) and add(1000, 72, 0, 600, last=False) and 3000, {}),
    "is dim, and he does not come": (dim, {}),
    "is dim, and he comes between the two": (dim, {130: comes}),
    "is dim, and he comes after them": (dim, {1500: comes}),
    "is dim, and it is said that he is not there": (dim, {-300: nobody}),
    "is grey, as he has gone": (lambda: sim.rx(900, [dict(t="chief.gone")]) and 1700, {}),
    "a row of DECISIONS": (lambda: slide(1000, False) or 1800, {}),
}
def came_of(name, *gaps):   # everything that came of a tap, and of others so long after the one before was lifted
    how, meanwhile = LIGHTS[name]
    boot("twice", *FIXTURE[1:], listing(rows_of(3)))
    t = how()
    first = min([0, *meanwhile])
    before = len(sim.sent) if first == 0 else 0
    todo, at = [(t + ms, lambda x, what=what: what(x)) for ms, what in meanwhile.items()], t
    for gap in (None, *gaps):
        at += 0 if gap is None else 90 + gap
        todo.append((at, lambda x: press(x, 300, 260)))
    for x, do in sorted(todo, key=lambda one: one[0]): do(x)
    sim.cmd({"at": t + 3200})
    now = sim.screen()
    told = [tuple(m.get(k) for k in ("t", "op", "by", "decision", "ok")) for m in sim.sent[before:] if m["t"] in ("chief.control", "chief.played", "voice.begin", "voice.end", "voice.abort")]
    ends("two taps")
    if now["page"] != "off":   # that they are here, which any touch tells once in a while. Where he is gone each tap tells it: a wish to know why
        told = [one for one in told if one[1] != "seen"]
    return now["page"], now["light"], now["mic"], now["talk"], now["lit"], told
for name in LIGHTS:
    one = came_of(name)
    for gaps in ((80,), (200,), (390,), (410,), (550,), (690,), (150, 150)):
        more = came_of(name, *gaps)
        check(more == one, f"tapped again after {gaps} ms, {name}: {more}, and not as of one tap: {one}")
# Later it is one, and so is a tap after a swipe. A second one that stays long is none either.
check(came_of("at rest", 750)[1:4] == ("rests", False, False), "0.75 s after the first it ends the talk")
boot("a tap and a long press")
press(1000)
long_press(1290)
check(mic() and talk() and not overs(), f"the talk of the first goes on: {ops()}")
ends("a tap and a long press")
boot("a tap and a swipe", listing(rows_of(3)))
press(1000)
slide(1150, False)
row(1400, 1)
check(ops()[-1] == "next" and light() == "thinks", f"a tap, a swipe, and a tap on a row in half a second: {ops()}")
ends("a tap and a swipe")

# They look at DECISIONS while he says goodbye, and tap a row just as he ends. That one goes on: no word of the last talk's end comes after it.
boot("a row at his goodbye", listing(rows_of(3)))
for k, late in enumerate(range(-60, 260, 20)):
    t = 1000 + 6000 * k
    sim.rx(t, [dict(t="ping")])
    check(say(t, 300 + k, ends=True, ms=1500), "a goodbye")
    slide(t + 700, False)
    before = len(sim.sent)
    row(t + 1420 + late, 1)
    sim.cmd({"at": t + 1950})
    said = [m.get("op", m["t"]) for m in sim.sent[before:] if m["t"] in ("chief.control", "chief.played")]
    check("next" in said and "over" not in said[said.index("next"):] and light() == "thinks", f"a tap {late} ms on: {said} {light()}")
    sim.rx(t + 2000, [dict(t="chief.end")])
    sim.cmd({"at": t + 2100})
    if talk(): press(t + 2600)
    sim.rx(t + 4000, [dict(t="ping")])
    sim.cmd({"at": t + 5000})
    check(not talk(), f"{late}: over")
ends("a row at his goodbye")

# What belongs to a session ends with it: a clip, a recording, a think, and what waited. One tap on the light does not, where Harness has
# started again and he had not said a word yet: it had been to nobody (below).
for change in ("another computer", "a replug", "a restart"):
    for state in ("recording", "thinking", "speaking"):
        boot(f"session-{change}-{state}".replace(" ", "-"), dict(t="chief.light", waiting=0 if state != "speaking" else 2), listing(rows_of(2)))
        case = f"{change} while {state}: "
        if state == "speaking":
            check(say(1000, 90, ms=1500), case + "a clip")
        else:
            press(1000)
        if state == "thinking":
            sound(1110, 1790, 4000)
            press(1800)
        sim.rx(2000, FIXTURE[:1])   # a keepalive on the same link keeps it all
        sim.cmd({"at": 2100})
        check(light() == {"recording": "listens", "thinking": "thinks", "speaking": "speaks"}[state], case + "a keepalive changes nothing")
        voices = [m["t"] for m in sim.sent if m["t"].startswith("voice.")]
        if change == "another computer":
            sim.rx(2300, [dict(FIXTURE[0], machine=dict(id="another", name="Other"))])
        elif change == "a replug":
            sim.cmd({"at": 2300, "host": False})
            sim.cmd({"at": 2900, "host": True})
            sim.rx(3000, FIXTURE[:1])
        else:   # a frame with no number on a numbered link: Harness started again, and asks who is there
            greeted = count("hello")
            sim.cmd({"at": 2300, "rx": base64.b64encode(frame(dict(t="hello"))).decode()})
            check(count("hello") == greeted + 1, case + "it greets at once")
            sim.rx(3000, FIXTURE[:1])
        sim.rx(3100, READY)
        sim.cmd({"at": 3700})
        again = change == "a restart" and state != "speaking"
        check((light(), mic(), talk()) == (("listens", True, True) if again else ("rests", False, False)) and not sim.screen()["rows"], case + "the new session starts from nothing")
        check(not played() and [m["t"] for m in sim.sent if m["t"].startswith("voice.")] == voices + ["voice.begin"] * again, case + "and hears nothing of the old one")
        if again: press(3710)
        check(say(3800, 90), case + "a clip of the new one, under the same number")
        sim.cmd({"at": 4200})
        check(played() == [(90, True)], case + "is heard")
        press(4300)
        check(mic() and sent("voice.begin")[-1]["agentId"] == "@chief", case + "and it listens: that tap was on its way to stop him")
        press(5100)
        check(not mic() and overs()[-1:] == ["tap"], case + "a later one ends the talk")
        ends(case)

# The computer locks: the glass goes dark, Chief is silent, and what waits still waits at the unlock, on the screen they
# were on.
boot("lock", dict(t="chief.light", waiting=3), listing(rows_of(3)))
check(say(1000, 100, ms=1500), "a clip")
sim.rx(1300, [dict(t="sleep")])
sim.cmd({"at": 1500})
check(played() == [(100, False)] and light() == "rests" and not talk() and not overs(), "a lock cuts Chief off, as the computer knows")
check(not say(1600, 101), "and nothing is said to an empty chair")
sim.rx(1700, [dict(t="chief.light", waiting=4), listing(rows_of(4))])
check(ops() == [], "a lock is no touch")
press(2000)
sim.cmd({"at": 2200})
check(ops() == ["seen", "wakeDisplay"] and texts(sim.screen()) == ["Waiting for Mac"] and not sim.hit("chief"), f"a touch on the dark glass wakes the Mac, and only that: {ops()}")
press(2600)
check(ops() == ["seen", "wakeDisplay"] and not count("voice.begin"), "a second one while it waits is nothing")
wait(3000, 7000)
press(7300)
check(ops() == ["seen"] + ["wakeDisplay"] * 2, "after five seconds it asks again")
sim.rx(7800, [dict(t="wake")])
sim.cmd({"at": 8000})
check(colour() == "blue" and len(sim.screen()["rows"]) == 4 and light() == "rests", "the unlock shows what came meanwhile")
slide(8100, False)
check(page() == "decisions", "on DECISIONS")
press(8400, 360, 84 + 60)
check(ops()[-1] == "next" and light() == "thinks", "a tap asks for one")
sim.rx(8500, [dict(t="sleep")])
sim.cmd({"at": 8700})
check(not talk() and not overs(), "a lock ends the talk")
sim.rx(9000, [dict(t="wake")])
sim.cmd({"at": 9100})
check(page() == "decisions" and light() == "rests" and not sim.screen()["lit"], "and they are back where they were")
sim.cmd({"at": 9150, "button": "press"})
press(9200)
check(mic(), "a talk")
sim.rx(9500, [dict(t="sleep")])
sim.cmd({"at": 9700})
check(not mic() and [m["uploadId"] for m in sent("voice.abort")] == [upload()], "a lock discards words still being said")
sim.rx(9900, [dict(t="wake")])
sim.cmd({"at": 10000, "button": "press"})
check(page() == "chief", "the side button is the light")
press(10200)
sound(10400, 10950, 4000)
press(11000)
sim.rx(11100, [dict(t="sleep")])
sim.cmd({"at": 11200})
check(count("voice.end") == 1 and count("voice.abort") == 1, "but not words the person finished")
heard(11300)
check(not say(11400, 102, answer=True), "whose answer waits for the unlock")
# A finger that is down through the unlock is no tap on what appears under it.
sim.cmd({"at": 16500, "touch": [[1, 360, 290, 16500]]})
sim.rx(16600, [dict(t="wake")])
sim.cmd({"at": 16800, "touch": [[0, 360, 290, 16800]]})
check(not mic() and light() == "rests", "the touch that wakes the Mac does nothing else")
# A talk that ends while their words are still being made out holds the next one back for not a moment.
press(17000)
sound(17110, 17780, 4000)
press(17800)
sim.cmd({"at": 17900, "button": "press"})
check(not talk() and count("voice.end") == 2, "over before the words are in")
press(18600)
sim.cmd({"at": 18750})
check(mic() and talk(), "and the next begins at once")
press(19400)
sim.cmd({"at": 19600})
# The side button switches the glass off. The computer cannot know, so a talk is over by it.
press(20400)
sim.cmd({"at": 20800, "button": "press"})
check(overs() == ["tap"] * 3 and not mic(), "on the light it ends the talk")
check(say(21100, 103, ms=1500), "Chief begins another")
slide(21300, True)
sim.cmd({"at": 21600, "button": "press"})
check(page() == "chief" and light() == "speaks", "from Live it goes to the light, and he speaks on")
sim.cmd({"at": 22400, "button": "hold"})
sim.cmd({"at": 22600})
check(sim.screen()["dark"] and not talk() and overs() == ["tap"] * 4 and played()[-1] == (103, False), f"held, it is dark, and the talk is over: {overs()}")
last = [m["t"] + m.get("by", "") for m in sim.sent if m["t"] == "chief.played" or m.get("op") == "over"]
check(last[-2:] == ["chief.played", "chief.controltap"], "after what came of the clip")
ends("lock")
# A note that is on its way keeps the glass lit at a lock until it has arrived. The talk is over all the same, as the computer has it.
boot("a lock behind a note", *FIXTURE[1:])
press(1000)
sound(1100, 1800, 4000)
press(1900)
heard(2300)
slide(2500, True)
one = RING[0]["id"]
sim.tap(3000, sim.hit("follow", one))
sound(3200, 4000, 3000)
sim.tap(4100, sim.hit("follow", one))
check(talk() and not mic() and not sim.screen()["dark"], "Chief thinks, and a note is on its way")
sim.rx(4300, [dict(t="sleep")])
sim.cmd({"at": 4400})
check(not sim.screen()["dark"] and not talk() and light() == "rests", f"the lock ends the talk: {light()}")
sim.rx(4600, [dict(t="voice.transcript", agentId=one, uploadId=upload(), text="go on"), dict(t="wake")])
sim.cmd({"at": 4800})
check(not talk() and not mic() and not overs() and sends(one), f"the note arrives, and nothing is said of a talk: {overs()}")
ends("a lock behind a note")

# Nobody is there: no computer, or one without Chief. The light is dim and still, and a touch on it is told no.
def shakes(t, what):   # the light turns left and right, and is back in its place
    ring = lambda: next(r["x"] for r in sim.screen()["runs"] if r["w"] == 400)
    seen = []
    for at in range(t, t + 420, 30):
        sim.cmd({"at": at})
        seen.append(ring())
    sim.cmd({"at": t + 500})
    check(min(seen) < 153 and max(seen) > 171 and ring() == 160, what + f": the light says no {seen}")


sim = Sim("nobody")
sim.cmd({"at": 0, "host": True})
sim.cmd({"at": 0})
def off(what): check(page() == "off" and colour() == "off" and not sim.screen()["hits"] and light() == "rests" and not talk(), what); wordless(what)
off("a cold start is a light that is off")
capture("08-off")
still = pixels()
sim.cmd({"at": 200})
check(pixels() == still, "it does not breathe")
press(210)
shakes(300, "a tap with no computer")
slide(900, False)
check(page() == "decisions" and not sim.screen()["rows"] and texts(sim.screen()) == ["Decisions"] and not sim.hit("chief"), "DECISIONS is there, with nothing in it but its title")
slide(1400, True)
off("back at the light")
sim.rx(1700, [*FIXTURE, dict(t="needs", total=0, items=[]), dict(t="chief.sent"), dict(t="chief.say", id=1, answer=False, ends=False)])
sim.cmd({"at": 1800})
off("a computer without Chief")
check(pcm(1810, 1, 0, 640, last=True) == -1, "a clip before chief.ready is not taken")
for i, touch in enumerate((lambda t: press(t), lambda t: long_press(t - 1410), lambda t: stroke_up(t - 110))):
    touch(2700 + 2200 * i)
    shakes(2790 + 2200 * i + 30, ("a tap", "a long press", "a stroke up")[i])
check(not ops() and not count("voice.begin") and not count("voice.abort"), "and nothing leaves the Pro")
# Live works in full.
one, two = RING[0]["id"], RING[1]["id"]
slide(9000, True)
check(page() == "live" and sim.hit("follow", one) and sim.hit("follow", two), "Live has every agent")
capture("09-live-without-chief")
sim.tap(9300, sim.hit("follow", one))
check(mic() and sent("voice.begin")[-1]["agentId"] == one, "a tap on a tile talks to its agent")
sound(9500, 10300, 3000)
sim.tap(10400, sim.hit("follow", one))
check(count("voice.end") == 1 and sends(one) and not mic(), "a second sends it, and its pet does so at once")
sim.rx(10700, [dict(t="voice.transcript", agentId=one, uploadId=upload(), text="run the tests"), dict(t="turn.started", agentId=one)])
sim.cmd({"at": 10800})
check(sends(one), "that is played to its end")
sim.cmd({"at": 13600})
check(not button(one)["green"] and button(one)["works"] and button(one)["seen"] == 255, "then its figure is back, and works")
sim.rx(13700, [dict(t="turn.done", agentId=one), dict(t="summary", agentId=one, text="done", recap="All 41 tests pass.", tier="list")])
sim.cmd({"at": 13800})
check(not button(one)["works"], "and stands still when its answer is there")
sim.rx(14600, [dict(t="needs", total=1, items=[dict(id="q1", agentId=two, ageS=5, kind="card", act="v", text="Ship the beta tonight?", take=True)])])
sim.cmd({"at": 15100})
check(button(two)["green"], "a waiting one is green")
capture("10-question-without-chief")
slide(16100, False)
off("and a swipe right is back at the light")
check(not ops(), "with not one word to Chief")
# Chief comes, goes, and comes back, in one session.
sim.rx(16300, READY)
sim.cmd({"at": 16850})
check(page() == "chief" and colour() == "blue" and sim.hit("chief"), "chief.ready lights it")
for i, state in enumerate(("resting", "listening", "thinking", "speaking")):
    t = 17000 + 3000 * i
    sim.rx(t - 620, [dict(t="chief.light", waiting=2 if state == "resting" else 0)])
    if state == "listening":
        press(t)
    if state == "thinking":
        press(t - 600)
        sound(t - 490, t + 190, 4000)
        press(t + 200)
    if state == "speaking":
        check(say(t, 200, ms=1000), "a clip")
    ends_with = count("voice.abort")
    sim.rx(t + 300, [dict(t="chief.gone")])
    sim.cmd({"at": t + 860})
    off("Chief ended while " + state)
    check(not mic() and count("voice.abort") == ends_with + (state in ("listening", "thinking")), "and the words to it are discarded")
    press(t + 1000)
    shakes(t + 1120, "then a tap")
    check(not say(t + 1650, 210 + i), "and no clip is taken")
    sim.rx(t + 1800, READY)
    sim.cmd({"at": t + 2350})
    check(page() == "chief" and colour() == "blue" and light() == "rests" and not talk(), "back: lit, and at rest")
check(played() == [(200, False)], "the clip did not reach its end")
slide(29000, True)
sim.tap(29300, sim.hit("follow", one))
sim.rx(29600, [dict(t="chief.gone")])
sim.cmd({"at": 29900})
check(mic() and page() == "live", "a note to an agent goes on without Chief")
sim.tap(30000, sim.hit("follow", one))
sim.rx(30300, [dict(t="voice.transcript", agentId=one, uploadId=upload(), text="go on")])
sim.cmd({"at": 30400})
check(sends(one) and not mic(), "and arrives")
sim.rx(30500, READY)
sim.cmd({"at": 30600})
check(page() == "live", "Chief's return does not take the glass")
# A gap in the cable, shorter than the screen's hold.
sim.cmd({"at": 33000, "host": False})
sim.cmd({"at": 33500})
check(page() == "live", "an unplugged Pro stays where it was")
sim.tap(33900, sim.hit("follow", one))
sim.cmd({"at": 34100})
check(page() == "live" and not mic() and "Not connected" in texts(sim.screen()), "Live still shows who is there, and says why a key does not talk")
sim.cmd({"at": 34200, "host": True})
sim.rx(34300, FIXTURE[:1])
sim.rx(34400, READY)
sim.cmd({"at": 34500})
sim.tap(34600, sim.hit("follow", one))
check(mic(), "and it does again once the computer is back")
sim.rx(35000, [dict(t="turn.started", agentId=two)])
sim.cmd({"at": 35200})
check(button(two)["works"] and button(two)["seen"] == 255, "one works")
sim.cmd({"at": 36000, "host": False})
sim.cmd({"at": 54000})
buttons = sim.screen()["keys"].values()
check(len(buttons) == len(RING) and all(0 < b["seen"] < 128 and not b["works"] and not b["green"] for b in buttons) and not mic(), "and gone for longer: all of them are dim and still")
ends("nobody")

# Chief is gone for a while, his voice or his model refused: what waits stays, grey, and a tap asks whether he is back.
boot("gone", listing([dict(r, urgent=i == 0) for i, r in enumerate(rows_of(6))]))
slide(900, False)
def inks(): return [r["x"] for r in sim.screen()["runs"] if r["w"] == 672]
before = rows()
sim.rx(1500, [dict(t="chief.gone")])
sim.cmd({"at": 2100})
check(page() == "decisions" and rows() == before, "the rows stay")
asked = ops().count("seen")
row(2300, 1)
sim.cmd({"at": 2450})
moved = inks()
check(page() == "decisions" and not talk() and moved[1] != 24 and moved[0] == moved[2] == 24, f"a tap on one: it shakes its head, and no other: {moved}")
sim.cmd({"at": 2900})
check(inks()[1] == 24, "and stands again")
row(3100, 2)
check(ops().count("seen") == asked + 2 and "next" not in ops(), f"the computer hears of each such tap: {ops()}")
check(not say(3300, 220, ms=400), "it can begin no talk")
check(say(3500, 221, ends=True, ms=600), "but say why he is gone")
sim.cmd({"at": 3800})
check(page() == "chief" and light() == "speaks" and colour() == "blue", "on the light")
sim.cmd({"at": 4700})
check(page() == "decisions" and played()[-1] == (221, True) and overs() == ["end"] and not mic() and rows() == before, "and that is all")
check(not say(4800, 223, ends=True), "once for a tap")
check(not say(13500, 222, ends=True), "later than ten seconds after a tap nobody asked")
slide(14000, True)
sim.cmd({"at": 14300})
still = pixels()
sim.cmd({"at": 15300})
check(page() == "off" and colour() == "off" and pixels() == still, "the light is grey, and still")
press(15400)
check(ops()[-1] == "seen" and ops().count("seen") == asked + 3, "a tap on it asks as well")
slide(16000, False)
sim.rx(17000, [dict(t="chief.ready"), listing([dict(r, urgent=i == 0) for i, r in enumerate(rows_of(6))])])
for at in (17020, 17100, 17300):
    sim.cmd({"at": at})
    check(rows() == before, "he is back, and nothing jumps")
row(17500, 1)
check(page() == "chief" and light() == "thinks" and sent("chief.control")[-1]["decision"] == "d1", "a tap is a talk again")
ends("gone")

# His process may end as he says why he is not there. The computer cuts the sentence and says that he is gone once more: the light held half of it,
# and thought about the rest for 25 seconds (2026-12-30, with the computer's own code at the other end).
for has in (0, 700):   # announced alone, or half of it in
    boot(f"gone as he says why, {has}")
    sim.rx(1500, [dict(t="chief.gone")])
    press(1700)
    sim.rx(1900, [dict(t="chief.say", id=231, answer=False, ends=True)])
    check(not has or add(1910, 231, 0, has, last=False), "the first of it")
    sim.cmd({"at": 2300})
    check(light() == ("speaks" if has else "rests"), f"he says why: {light()}")
    sim.rx(2400, [dict(t="chief.gone")])
    sim.cmd({"at": 2600})
    check(light() == "rests" and not talk() and page() == "off" and played() == [(231, False)] * bool(has), f"with {has} ms of it in, that is all: {light()} {played()}")
    check(pcm(2700, 231, has * 32, 640) == -1, "the rest is refused")
    sim.rx(3000, READY)
    press(3300)
    check(mic() and light() == "listens", "and a tap works once he is back")
    ends("gone as he says why")

# Or he is not there as the Pro greets a computer that is new to it: a tap asks the same.
boot("not there")
sim.cmd({"at": 1000, "host": False})
sim.cmd({"at": 21000, "host": True})
sim.rx(21300, [FIXTURE[0], dict(t="chief.gone")])
asked = ops().count("seen")
press(21500)
check(ops().count("seen") == asked + 1 and not talk() and not mic(), f"the computer hears of it: {ops()}")
check(say(21700, 230, ends=True, ms=400), "and he says why")
sim.cmd({"at": 22600})
check(played()[-1] == (230, True) and page() == "off" and not talk() and not mic(), "which is all")
sim.rx(23000, READY)
sim.cmd({"at": 23100})
check(page() == "chief" and not talk() and not mic() and light() == "rests", "also when he comes soon after: that tap had its answer")
sim.rx(23200, [dict(t="chief.gone")])
sim.cmd({"at": 23600, "button": "hold"})
sim.cmd({"at": 24600, "button": "press"})
press(25200)
check(page() == "off" and ops().count("seen") == asked + 2, f"dark in between, it still does: {ops()}")
ends("not there")

# They plug it in and tap before the computer has said that Chief is there. One tap on the light waits ten seconds for him: the first time
# ever he takes as long as 9 s (2026-12-29).
def plugged(what, *touches, at=3500, frames=()):   # `chief.ready` comes at [at]
    global sim
    sim = Sim("early")
    sim.cmd({"at": 0, "host": True})
    sim.cmd({"at": 0})
    for touch in touches: touch()
    sim.rx(at - 100, [FIXTURE[0], dict(t="chief.gone"), *frames])
    sim.rx(at, READY)
    sim.cmd({"at": at + 60})
def talks(what): check(mic() and talk() and light() == "listens" and count("voice.begin") == 1 and ops() == ["talk"], f"{what}: the talk begins as he comes: {light()} {ops()}")
def stays(what): check(not mic() and not talk() and light() == "rests" and not count("voice.begin") and not ops(), f"{what}: he comes, and that is all: {light()} {ops()}")
plugged("a tap", lambda: press(1000), lambda: shakes(1120, "a tap before he is there"))
talks("a tap")
press(3700)
check(mic() and not overs(), "a second one that was on its way for a dim light shuts nothing")
press(4600)
check(not mic() and not talk() and overs() == ["tap"], "and one that saw it listen does")
ends("a tap before he is there")
plugged("two taps", lambda: press(1000), lambda: press(1700))
talks("two taps")
ends("two taps before he is there")
plugged("a long press", lambda: long_press(1000))
talks("a long press")
ends("a long press before he is there")
plugged("the first time", lambda: press(1000), at=9900)
talks("the first time")
ends("the first time")
plugged("longer ago", lambda: press(300), at=10500)
stays("longer ago")
press(11000)
check(mic() and ops() == ["seen", "talk"], "and a tap is a tap")
ends("a tap too long before")
for what, touch in (("a stroke", lambda: stroke_up(2000)), ("on Live", lambda: (press(1500), slide(2000, True)))):
    plugged(what, touch)
    stays(what)
    ends(what + " before he is there")
plugged("a locked computer", lambda: press(1500), frames=[dict(t="sleep")])
stays("a locked computer")
ends("a tap on a locked computer's Pro")
# Harness starts again, as at every update: it is away for some seconds, and until the next one speaks the light looks as ever. A tap then
# opened the microphone for nobody, and was forgotten as Chief came (2026-12-30, with the computer's own code at the other end).
def restarted(what, *touches, back=4000):   # Harness ended at 1000; the next one asks at [back], and Chief is there a second later
    boot("restarted-" + what.replace(" ", "-"))
    for touch in touches: touch()
    sim.cmd({"at": back, "rx": base64.b64encode(frame(dict(t="hello"))).decode()})
    sim.cmd({"at": back + 30})
    check(page() in ("off", "live") and not mic() and not talk(), f"{what}: with the next Harness there and no Chief yet the light is off")
    global before
    before = (len(ops()), count("voice.begin"))
    sim.rx(back + 40, [FIXTURE[0], dict(t="chief.gone")])
    sim.rx(back + 1000, READY)
    sim.cmd({"at": back + 1060})
def goes_on(what): check(mic() and talk() and light() == "listens" and ops()[before[0]:] == ["talk"] and count("voice.begin") == before[1] + 1, f"{what}: the talk begins with the next Chief: {light()} {ops()}")
def is_over(what): check(not mic() and not talk() and light() == "rests" and not ops()[before[0]:] and count("voice.begin") == before[1], f"{what}: it rests: {light()} {ops()}")
restarted("a tap", lambda: press(1500))
goes_on("a tap")
words(5200)
sound(6100, 7300, 0)
check(light() == "thinks" and count("voice.end") == 1, "and what they say in it is heard")
ends("a tap while Harness starts again")
restarted("two quick taps", lambda: press(1500), lambda: press(1900))
goes_on("two quick taps")
ends("two quick taps while Harness starts again")
restarted("words to nobody", lambda: press(1500), lambda: words(1700))
goes_on("words to nobody")
ends("words to nobody")
restarted("the finger just lifted", lambda: press(3890))
goes_on("the finger just lifted")
ends("the finger just lifted")
restarted("a second tap ended it", lambda: press(1500), lambda: press(2600))
is_over("a second tap ended it")
ends("a second tap ended it")
restarted("too long ago", lambda: press(1500), back=10700)
is_over("too long ago")
ends("a tap too long before the next Chief")
restarted("he had begun", lambda: check(say(1500, 40, ms=1500), "he begins"))
is_over("he had begun")
ends("he had begun")
restarted("he had answered", lambda: press(1500), lambda: words(1700), lambda: sound(2600, 3800, 0), lambda: check(say(3800, 41, answer=True, ms=300), "his answer"), back=5000)
is_over("he had answered")
ends("he had answered")
restarted("on Live", lambda: press(1500), lambda: slide(2200, True))
is_over("on Live")
ends("on Live")

# ---- Live: every agent, by touch, and what the computer really receives ------------------------------------------
ids = [f"w{i}" for i in range(10)]
agents = [dict(RING[0], id=key, name=f"Checkout migration {i:02d}", host="harness", engine="claude" if i % 2 else "codex")
          for i, key in enumerate(ids)]
tab = dict(FIXTURE[1]["items"][0], agents=len(ids), agentIds=ids, panes=len(ids))


def need(ident, agent, text, take=True):
    return dict(id=ident, agentId=agent, ageS=12, kind="card" if take else "pane", act="v" if take else "", text=text, take=take)


def keys():   # the tiles that talk, in the order they are drawn
    return [h["id"] for h in sim.screen()["hits"] if h["action"] == "follow"]


def keys_say_more(): return [r["text"] for r in sim.screen()["runs"] if "text" in r and "gone" in r["text"].lower()]   # any words of an agent that went


def tiles():
    return [tuple(h[k] for k in ("x", "y", "w", "h")) for h in sim.screen()["hits"] if h["action"] == "follow"]


def ring_on(): return any(b["light"] or b["pet"] for b in sim.screen()["keys"].values())   # the light on a key, or a pet that listens or sends there
def talks_on(k): return (button(k)["light"] > 0) != (button(k)["pet"] == "listens") and not button(k)["green"]   # the one or the other: its key is black and has the light, for as long as somebody talks there
def is_itself(k): return button(k)["seen"] == 255 and button(k)["is"] == "up" and not ring_on()   # a key with nobody on it: figure and name
def waits_on(k): return button(k)["green"] == 255 and button(k)["lamp"] == 15 and button(k)["seen"] == 255 and not ring_on()   # a green one that they pressed: lit
def greens(): return {k for k, b in sim.screen()["keys"].items() if b["green"] > 127}


def crop(h, w=216, height=144):
    path = os.path.join(out, "tile.png")
    sim.cmd({"png": path})
    with Image.open(path) as pic:
        data = pic.convert("RGB").crop((h["x"], h["y"], h["x"] + w, h["y"] + height)).tobytes()
    return [data[i:i + 3] for i in range(0, len(data), 3)]


def home(what): check(page() == "chief" and light() == "rests" and not mic(), what)


# One visit, two notes. Incoming work and a new order cannot move the tile under the finger.
# The first agent has a pet, the second has none: the ring is there for it.
boot("notes", dict(t="agents.begin"), *[dict(a, engine="pi") if a["id"] == "w4" else a for a in agents], dict(t="agents.end", total=len(ids), tab="desk-1"),
     *[dict(t="turn.started", agentId=k) for k in ids[:-1]], dict(t="chief.keys", ids=["w9", "w4", "w8"]))
sim.rx(830, [dict(t="sleep")])
sim.rx(860, [dict(t="wake")])
slide(900, True)
order = keys()
check(page() == "live" and len(order) == 9 and order[:3] == ["w9", "w4", "w8"], "the agents talked to last come first, also after a sleep")
check({(h["action"], h["y"] == 0) for h in sim.screen()["hits"]} == {("follow", False), ("pick_app", True)}, "Live is its agents and the line over them, with no button to page or go back")
check(all(button(k)["seen"] and not button(k)["green"] and button(k)["works"] == (k != ids[-1]) for k in order), "each key has its engine's figure, which moves as its agent works")
check({w for w in texts(sim.screen())} <= {w for a in agents for w in (a["name"], *a["name"].rsplit(" ", 1), *a["name"].split(" ", 1))} | {"All"}, f"and its name, and no other word: {texts(sim.screen())}")
capture("20-live")
for i, key in enumerate(["w9", "w4"]):
    base = 1300 + 2600 * i
    h = sim.hit("follow", key)
    sim.tap(base, h)
    sim.cmd({"at": base + 340})
    check(sent("voice.begin")[-1]["agentId"] == key and keys() == order and talks_on(key), "a tap opens the microphone for that agent, in place")
    before = crop(h)
    face = [before[y * 216 + x] for y in range(22, 144) for x in range(48, 184)]   # without the light round the key's foot
    check((sum(b > r + 45 and b > 150 for r, g, b in face) > 900) == i and sum(max(p) > 150 for p in face) > 900, f"the {('pet listens', 'tile is the bright light')[i]}")
    rows = [w for w in texts(sim.screen()) if w.startswith("migration")]   # the second row of each name
    check(len(rows) == 8 - i and sends("w9") == i and not {"Cancel", "Listening", "×", "↑"} & set(texts(sim.screen())), f"it has the key to itself, with no name and no button, and so has the first, which still sends: {texts(sim.screen())}")
    capture("21-note")
    sound(base + 350, base + 900, 2700)
    check(sum(a != b for a, b in zip(before, crop(h))) > (300, 800)[i], ("the pet moves", "the ring moves with the voice")[i])
    sound(base + 900, base + 2120, 0)
    check(count("voice.end") == i and talks_on(key), "a pause never sends a note")
    sim.tap(base + 2130, h)
    sim.cmd({"at": base + 2460})
    check(count("voice.end") == i + 1 and (is_itself, sends)[not i](key) and not mic(), "the second tap sends it, once, and the key is as it was, or its pet sends")
    result, started = dict(t="voice.transcript", agentId=key, uploadId=upload()), dict(t="turn.started", agentId=key)
    sim.rx(base + 2470, [dict(t="chief.keys", ids=["w4", "w9"]), *([started, result] if i else [result, started])])
    sim.cmd({"at": base + 2560})
    check(keys() == order and not button(key)["green"] and (sends(key) if not i else button(key)["works"]), "its figure works as its turn begins, and no key has moved")
check(button("w9")["works"] and button("w9")["seen"] == 255, "the first one's as well, now that its pet has sent")
check([m["agentId"] for m in sent("voice.begin")] == ["w9", "w4"] and not count("agent.open") and ops() == ["seen"], "two notes, and no detour")
slide(6800, False)
home("a swipe right is the light")
slide(7200, True)
check(keys()[:2] == ["w4", "w9"], "the new order is there at the next visit")
sim.rx(7470, [dict(t="chief.keys", ids=["w8", "w4", "w9"])])
sim.cmd({"at": 7620})
check(keys()[:3] == ["w8", "w4", "w9"], "words typed on the computer bring their agent to the front of a Live at rest")
sim.rx(7650, [dict(t="chief.keys", ids=["w8", "x" * 48])])
sim.cmd({"at": 7700})
check(keys()[:3] == ["w8", "w4", "w9"], "an id that does not fit changes nothing")
sim.cmd({"at": 8050})
sim.tap(8060, sim.hit("follow", "w4"))
sim.cmd({"at": 8250})
sim.tap(8260, sim.hit("follow", "w9"))
check(count("voice.end") == 2 and mic(), "a tap on another agent neither sends a note nor turns it")
stroke_up(8400, start=694)
check(count("voice.abort") == 1 and not mic(), "a stroke up discards it")
sim.tap(8700, sim.hit("follow", "w4"))
h = sim.hit("follow", "w4")
sim.cmd({"at": 9280, "touch": [[1, h["x"] + 70, h["y"] + 155, 9040], [1, h["x"] + 70, h["y"] + 85, 9140],
                              [1, h["x"] + 70, h["y"] + 19, 9240], [0, h["x"] + 70, h["y"] + 19, 9280]]})
check(count("voice.abort") == 2, "also one that starts on the tile")
# A question on a tile. It is that agent's all the same: a tap records a note to it, and never talks with Chief.
rows = [need("u", "w2", "Continuing", take=False), need("a", "w3", "Which target?"), need("b", "w4", "Which version?")]
sim.rx(9500, [dict(t="needs", total=len(rows), items=rows)])
sim.cmd({"at": 9700})
capture("22-questions")
check({"w3", "w4"} <= greens() and not {"?", "Which target?", "Which version?"} & set(texts(sim.screen())), f"who asks is green, and its words are not there: {greens()}")
check(set(keys()[:3]) == {"w3", "w4", "w2"}, f"and comes first: {keys()}")
sim.cmd({"at": 10100})
sim.tap(10150, sim.hit("follow", "w3"))
check(mic() and sent("voice.begin")[-1]["agentId"] == "w3" and page() == "live" and ops() == ["seen"], "a tap on it is a note to it")
stroke_up(10350, start=694)
check([m["agentId"] for m in sent("agent.open")] == [] and not hushes(), "and nothing of a note is Chief's")
# The computer locks just as a note was sent: what came of it is still heard, and the next one waits for nothing.
sim.tap(11000, sim.hit("follow", "w3"))
sound(11200, 11600, 3000)
sim.tap(11700, sim.hit("follow", "w3"))
sim.rx(11850, [dict(t="sleep")])
sim.rx(12100, [dict(t="voice.transcript", agentId="w3", uploadId=upload(), text="this one")])
sim.rx(12500, [dict(t="wake")])
sim.cmd({"at": 15000})
sim.tap(15100, sim.hit("follow", "w4"))
check(mic() and sent("voice.begin")[-1]["agentId"] == "w4", "a lock while a note is on its way loses nothing")
ends("notes")

# ---- Voice notes (docs/live-talk.md): on Live a press on a black key records one for its agent, and a press on a green one plays its answer ----
LINES = [dict(t="chief.ready", lines=True)]
def lines_on(name, *frames):   # they are on Live, and the computer knows voice notes
    boot(name, dict(t="agents.begin"), *agents, dict(t="agents.end", total=len(ids), tab="desk-1"), dict(t="chief.keys", ids=ids), *LINES, *frames)
    slide(900, True)
def told_him(): return [(m["op"], m.get("to") or m.get("by") or m.get("screen")) for m in sent("chief.control") if m["op"] != "seen"]
def begun(): return [(m["agentId"], m.get("to")) for m in sent("voice.begin")]
def ended(): return [(m["heard"], m.get("by")) for m in sent("voice.end")]
def on_line(): return sim.screen()["line"]   # whose key does something: it records, waits or plays
def dial(t, key): sim.tap(t, sim.hit("follow", key))
def word(t, **more): sim.rx(t, [dict(t="chief.heard", **more)])   # the computer made one out. On the light alone: hold, their sentence is not finished; over, they are through
def news(t, *keys): sim.rx(t, [dict(t="chief.news", ids=list(keys))])   # the green ones, whole
def tells(t, ident, key, ms=600, answer=True, ends=True):   # an agent's clip
    sim.rx(t, [dict(t="chief.say", id=ident, to=key, answer=answer, ends=ends)])
    return add(t, ident, 0, ms)
def wire(since):   # what went to the computer, in its order
    of = {"voice.begin": lambda m: m.get("to"), "voice.end": lambda m: m.get("by"), "voice.abort": lambda m: None, "chief.played": lambda m: m["ok"]}
    return [(m["op"], m.get("to") or m.get("by") or m.get("screen")) if m["t"] == "chief.control" else (m["t"], of[m["t"]](m)) for m in sim.sent[since:] if (m["t"] == "chief.control" and m["op"] != "seen") or m["t"] in of]
def rests_at(k): return is_itself(k) and on_line() == "" and not mic() and light() == "rests"

lines_on("a note")
check(hello_of(sim).get("lines") == "v4", "the Pro says that its keys record and play voice notes")
check(told_him() == [("screen", "light"), ("screen", "live")], f"the computer hears where they are as Chief is there, and where they go: {told_him()}")
before = len(sim.sent)
dial(1500, "w1")
sim.cmd({"at": 1900})
check(mic() and on_line() == "w1" and page() == "live" and talks_on("w1"), "a press on a black key opens the microphone for its agent, in place")
check(wire(before) == [("voice.begin", "w1")] and begun() == [("@chief", "w1")] and not count("agent.open"), f"and that is all the computer hears: {wire(before)}")
t = 1900
for rest in (3000, 8000, 15000):   # they think in the middle of it
    sound(t, t + 900, 3000)
    word(t + 900)
    wait(t + 900, t + 900 + rest)
    t += 900 + rest
    check(mic() and talks_on("w1") and wire(before) == [("voice.begin", "w1")] and not hushes(), f"a pause of {rest / 1000:g} s ends nothing, and nobody is told of it: {wire(before)}")
word(t, over=True)
word(t + 10, hold=True)
sim.rx(t + 20, [dict(t="chief.end", to="w1"), dict(t="chief.end", to="w1", renews=True), dict(t="chief.sent", to="w1")])
sim.cmd({"at": t + 100})
check(mic() and on_line() == "w1" and not count("voice.end"), "nor does anything that the computer may say")
sound(t + 100, t + 700, 3000)
dial(t + 800, "w1")
sim.cmd({"at": t + 1100})
check(wire(before) == [("voice.begin", "w1"), ("voice.end", "tap")] and not mic() and on_line() == "" and light() == "rests" and button("w1")["pet"] == "sends", f"a second press sends it, whole, in one recording, and its pet takes it along: {wire(before)}")
wait(t + 1100, t + 6000)
check(rests_at("w1") and wire(before) == [("voice.begin", "w1"), ("voice.end", "tap")], "then the key is at rest, and no microphone opens")
wait(t + 6000, t + 76000)
check(rests_at("w1") and not sim.screen().get("notice") and "No response yet. Check Harness on your computer." not in texts(sim.screen()), "nobody waits for a word that it arrived")
ends("a note")

# It is theirs alone to end it, or twenty seconds in which nobody as near as they are says a word.
def farther(t, until):   # people farther off, whose words the computer does not tell of
    for at in range(t, until, 500):
        sim.rx(at, [dict(t="ping")])
        sound(at, at + 400, 700); sound(at + 400, at + 500, 300)
lines_on("silence")
dial(1500, "w1")
wait(1700, 21300)
check(mic() and on_line() == "w1", "twenty seconds from the press")
wait(21300, 22200)
check(rests_at("w1") and ended() == [(False, "time")], f"nobody said a word: it is over, and the computer hears that it was the time: {ended()}")
dial(23000, "w1")
sound(23200, 24200, 3000); word(24200)
sound(24200, 24900, 40)   # a quiet room
wait(24900, 43500)
check(mic(), "twenty seconds from their last word")
wait(43500, 45200)
check(not mic() and on_line() == "" and ended()[-1] == (True, "time") and button("w1")["pet"] == "sends", f"and what they said goes: {ended()}")
wait(45200, 45500)
dial(45600, "w1")
sound(45800, 46700, 3000); word(46700)
sound(46700, 47300, 40)
dial(47400, "w1")   # one that they end themselves tells how loud they are
wait(47600, 50900)
dial(51000, "w1")
sound(51200, 52200, 3000); word(52200)
farther(52200, 71400)
check(mic(), "others talk on farther off")
farther(71400, 73700)
check(not mic() and ended()[-1] == (True, "time"), f"they hold it no longer: {ended()}")
wait(73700, 77500)
dial(78000, "w1")
sound(78200, 79200, 3000); word(79200)
sound(79200, 79900, 40)
wait(79900, 96500)
sound(96500, 97400, 3000)   # near, and no word of it is made out yet
sound(97400, 98100, 40)
wait(98100, 116000)
check(mic(), "a voice as near as theirs begins them anew, also before a word is made out")
wait(116000, 118500)
check(not mic(), "and then it is over")
ends("silence")

lines_on("ways out")
dial(1500, "w1")
sound(1700, 2400, 3000)
before = len(sim.sent)
dial(2500, "w2")
sim.cmd({"at": 2900})
check(wire(before) == [("voice.end", "tap"), ("voice.begin", "w2")] and mic() and on_line() == "w2" and talks_on("w2") and button("w1")["pet"] == "sends", f"another key: the first note goes, and the other begins: {wire(before)}")
sound(2900, 3500, 3000)
before = len(sim.sent)
stroke_up(3600, start=694)
sim.cmd({"at": 4000})
check(wire(before) == [("voice.abort", None)] and not mic() and on_line() == "" and button("w2")["pet"] == "", f"a stroke up throws it away: {wire(before)}")
dial(5000, "w3")
sound(5200, 5900, 3000)
before = len(sim.sent)
slide(6000, False)
check(wire(before) == [("screen", "light"), ("voice.end", "tap")] and page() == "chief" and not mic() and light() == "rests", f"a swipe away sends it: {wire(before)}")
slide(7000, True)
dial(8000, "w4")
sound(8200, 8900, 3000)
before = len(sim.sent)
sim.cmd({"at": 9000, "button": "press"})
sim.cmd({"at": 9100})
check(wire(before) == [("voice.abort", None)] and page() == "live" and not mic(), f"the side button throws it away, and they stay: {wire(before)}")
dial(10000, "w5")
dial(10200, "w5")
sim.cmd({"at": 10300})
check(mic() and on_line() == "w5" and count("voice.end") == 2, "two presses within a third of a second are one")
dial(11000, "w5")
sim.cmd({"at": 11100})
check(not mic() and ended()[-1] == (False, "tap"), f"and one later ends it, however short: {ended()}")
dial(11500, "w5")
sim.cmd({"at": 11700})
check(mic() and on_line() == "w5", "the next one, half a second on, begins another")
sim.rx(12000, [dict(t="agents.begin"), *[a for a in agents if a["id"] != "w5"], dict(t="agents.end", total=9, tab="desk-1")])
sim.cmd({"at": 12100})
check(on_line() == "" and not mic() and ended()[-1] == (False, "tap") and count("voice.abort") == 2 and not keys_say_more(), "its agent has no key any more: the note goes, as by a press, and the Pro says nothing")
dial(13000, "w6")
sound(13200, 13900, 3000)
sim.rx(13900, [dict(t="chief.gone")])
sim.cmd({"at": 13950})
check(on_line() == "w6" and mic() and not sim.screen()["news"], "Chief is gone, which changes nothing for their note")
sound(13950, 14400, 3000)
sim.tap(14500, sim.hit("follow", "w6"))
sim.cmd({"at": 14700})
check(on_line() == "" and not mic() and ended()[-1] == (True, "tap") and count("voice.abort") == 2, f"their press sends it: {ended()}")
wait(14700, 15300)
sim.tap(15400, sim.hit("follow", "w4"))
sim.cmd({"at": 15600})
check(begun()[-1] == ("w4", None) and mic(), "and a press takes a note the old way")
stroke_up(15700, start=694)
sim.rx(16400, LINES)
dial(17000, "w7")
sound(17200, 17900, 3000)
sim.rx(17900, [dict(t="chief.over")])
sim.cmd({"at": 18000})
check(not mic() and on_line() == "" and ended()[-1] == (True, "time"), f"another app takes the microphone: what they said until then goes, as by the time: {ended()}")
wait(18000, 21500)
dial(22000, "w8")
sound(22200, 22900, 3000)
sim.rx(22900, [dict(t="sleep")])
sim.cmd({"at": 23200})
check(mic() and on_line() == "w8" and not sim.screen()["dark"], "the computer locks: their note goes on")
sound(23200, 23800, 3000)
dial(23900, "w8")
sim.cmd({"at": 24200})
check(not mic() and sim.screen()["dark"] and ended()[-1] == (True, "tap") and count("voice.abort") == 3, f"and once it is over the glass is dark: {ended()}, {count('voice.abort')}")
ends("ways out")

lines_on("late")   # they press just as it ends by itself
dial(1500, "w1")
wait(1700, 21400)
at = 21400
while on_line() and at < 23000:
    at += 20
    sim.cmd({"at": at})
sim.tap(at + 150, sim.hit("follow", "w1"))
at += 400
sim.cmd({"at": at})
check(not mic() and on_line() == "", "that press was meant for the note that has just ended")
sim.tap(at + 800, sim.hit("follow", "w1"))
sim.cmd({"at": at + 1000})
check(mic(), "a second later it begins one")
ends("late")

lines_on("ten minutes")
dial(1500, "w1")
for at in range(1800, 600800, 2000):
    sound(at, at + 1700, 3000, 100)
    sound(at + 1700, at + 2000, 0, 100)
    sim.rx(at + 2000, [dict(t="ping"), dict(t="chief.heard")])
wait(601800, 603000)
check(not mic() and on_line() == "" and ended() == [(True, "time")] and len(begun()) == 1, f"one is full: it goes, and the key rests: {ended()}")
ends("ten minutes")

lines_on("answers", dict(t="settings.set", muted=False))
check(not tells(1500, 2, "w1"), "no agent speaks by itself")
news(1600, "w3", "w5")
sim.cmd({"at": 3000})
check(greens() == {"w3", "w5"} and not sim.screen()["beeps"] and not played() and light() == "rests", "two have something for them: green, and no sound")
check(not tells(3100, 3, "w3"), "nor does a green one speak until it is pressed")
before = len(sim.sent)
dial(3500, "w3")
lamps = set()
for at in range(3700, 5000, 50):
    sim.cmd({"at": at})
    lamps.add((waits_on("w3"), button("w5")["lamp"] == 15))
check(wire(before) == [("next", "w3")] and not mic() and on_line() == "w3" and lamps == {(True, False), (True, True)}, f"a press on a green one asks for it: it stays lit, while the other blinks on: {wire(before)}, {lamps}")
check(not tells(5000, 4, "w5") and not say(5050, 5) and not say(5060, 6, answer=True) and waits_on("w3"), "nobody else speaks now, not Chief")
check(tells(5100, 7, "w3", ms=900), "its clip")
sim.cmd({"at": 5500})
check(light() == "speaks" and talks_on("w3") and not mic() and greens() == {"w5"}, "plays on its key, whose green has gone")
news(5600, "w3", "w5", "w6")
sim.cmd({"at": 5700})
check(light() == "speaks" and "w6" in greens(), "what is new meanwhile is green at once, and ends nothing")
sim.cmd({"at": 6400})
news(6410, "w5", "w6")
sim.cmd({"at": 6800})
check(wire(before) == [("next", "w3"), ("chief.played", True)] and rests_at("w3") and greens() == {"w5", "w6"}, f"and that is the end of it: black, at rest, and no microphone: {wire(before)}")
wait(6800, 9000)
check(rests_at("w3") and not count("voice.begin"), "nor does one open later")
dial(9100, "w3")
sim.cmd({"at": 9300})
check(mic() and begun() == [("@chief", "w3")], "the next press records")
before = len(sim.sent)
dial(9900, "w5")
sim.cmd({"at": 10100})
check(wire(before) == [("voice.end", "tap"), ("next", "w5")] and waits_on("w5") and not mic(), f"from a note to a green one: {wire(before)}")
check(tells(10200, 8, "w5", ms=4000), "its clip")
sim.cmd({"at": 10800})
before = len(sim.sent)
dial(11000, "w5")
sim.cmd({"at": 11200})
check(wire(before) == [("chief.played", False)] and light() == "rests" and on_line() == "" and not mic(), f"a press stops it, and nothing else comes: {wire(before)}")
news(11210, "w6")
dial(12000, "w6")
check(tells(12200, 9, "w6", ms=4000), "another")
sim.cmd({"at": 12700})
before = len(sim.sent)
dial(12800, "w2")
sim.cmd({"at": 13100})
check(sorted(wire(before)) == [("chief.played", False), ("voice.begin", "w2")] and mic() and on_line() == "w2", f"a press on a black key stops it, and records: {wire(before)}")
stroke_up(13500, start=694)
news(14000, "w7", "w8")
dial(14500, "w7")
wait(14600, 24000)
check(waits_on("w7") and on_line() == "w7", "no clip yet")
wait(24000, 25200)
check(on_line() == "" and button("w7")["green"] and not mic(), "after ten seconds it is at rest, and green, as it still has something")
dial(26000, "w7")
sim.cmd({"at": 26200})
dial(26900, "w7")
sim.cmd({"at": 27100})
check(on_line() == "" and button("w7")["green"] and not mic() and not tells(27200, 10, "w7"), "a press while it waits: at rest, still green, and what comes late is not taken")
dial(28000, "w7")
news(28200, "w8")
sim.cmd({"at": 28700})
check(rests_at("w7") and greens() == {"w8"}, "nothing is new after all: at rest")
dial(29000, "w8")
check(tells(29200, 11, "w8", ms=300), "a short one")
at = 29500
while light() == "speaks" and at < 30500:
    at += 20
    sim.cmd({"at": at})
news(at + 10)
sim.tap(at + 60, sim.hit("follow", "w8"))
sim.cmd({"at": at + 300})
check(not mic() and on_line() == "", "a press just after its end was meant for it")
sim.rx(31000, [dict(t="chief.news", ids=["w6", "w7"]), *LINES, dict(t="chief.news", ids=["w6", "w7"])])
sim.cmd({"at": 34000})
check(set(sim.screen()["news"]) == {"w6", "w7"}, f"told again as Chief greets once more, they stay green: {sim.screen()['news']}")
sim.rx(34100, LINES)
sim.cmd({"at": 36000})
check(not sim.screen()["news"], "and where none is told any more, none is green")
check(not sim.screen()["beeps"], "nothing of all this was heard")
ends("answers")

lines_on("from Chief to a key")   # he still speaks as they swipe to Live and press one: with the note his talk is over, and nothing is told of it after that
slide(1500, False)
check(say(2000, 1, ms=6000), "he speaks")
sim.cmd({"at": 2600})
slide(2700, True)
before = len(sim.sent)
dial(3300, "w1")
sound(3500, 4300, 3000)
check(wire(before) in ([("chief.played", False), ("voice.begin", "w1")], [("voice.begin", "w1"), ("chief.played", False)]) and mic() and on_line() == "w1" and not overs(), f"he stops, and the note begins: {wire(before)}")
dial(4500, "w1")
sim.cmd({"at": 4800})
check(ended() == [(True, "tap")] and not overs(), f"and goes: {ended()}, {overs()}")
ends("from Chief to a key")

# Live stands still, and so does the Pro: it wakes once a second. A voice that comes in slowly begins all the same as soon as there is enough of it, whenever that is.
for at in (7110, 7440, 7770):
    lines_on("a slow voice", dict(t="chief.news", ids=["w1"]))
    dial(5000, "w1")
    sim.cmd({"at": 7000})
    check(waits_on("w1") and not any(b["works"] for b in sim.screen()["keys"].values()) and greens() == {"w1"}, "nothing moves on Live")
    sim.rx(at, [dict(t="chief.say", id=1, to="w1", answer=True, ends=True)])
    check(add(at + 20, 1, 0, 256, last=False), "a quarter of a second of it is there, and no more comes")
    sim.cmd({"at": at + 100})
    check(light() == "thinks" and waits_on("w1"), "it may be slow, or only just begun")
    sim.cmd({"at": at + 240})
    check(light() == "speaks" and not button("w1")["light"], f"a tenth of a second after its last bytes it speaks, at {at}: it {light()}")
    sim.cmd({"at": at + 400})
    check(talks_on("w1"), "and its key, whose green has gone first, has the light")
    ends("a slow voice")

# Green ones first, then whom they had to do with last. The keys take their places as soon as nothing holds them, and the list stays where it is.
def under(side): return [c for c, much in enumerate(sim.screen()[side]) if much]   # the columns in which the light of a green key comes out under the plate's edge
def bars(): return under("above") + under("below")
def ranks(t, *ids): sim.rx(t, [dict(t="chief.keys", ids=list(ids))])
lines_on("the order")
order = keys()
check(order == ids[:9] and not bars(), f"nothing is new: {order}")
sim.rx(1500, [dict(t="needs", total=1, items=[need("q", "w8", "Which one?")]), dict(t="turn.started", agentId="w7")])
sim.cmd({"at": 1800})
check(keys() == order, f"who only asks or only works stands nowhere special: {keys()}")
dial(2000, "w5")
sound(2200, 2900, 3000)
dial(3000, "w5")
ranks(3020, "w5", *[k for k in ids if k != "w5"])
sim.cmd({"at": 3400})
check(keys() == order and button("w5")["pet"] == "sends", "a note has gone: its pet sends it first")
wait(3400, 7000)
check(keys() == ["w5", *[k for k in ids if k != "w5"]][:9], f"then its key stands first: {keys()}")
news(7500, "w3")
wait(7500, 8200)
check(keys()[:3] == ["w3", "w5", "w0"], f"a green one before it: {keys()}")
spot = sim.hit("follow", "w3")
before = len(sim.sent)
news(9000, "w2", "w3")
sim.cmd({"at": 9040})
now = keys()
sim.tap(9100, spot)
sim.cmd({"at": 9250})
check(now[:2] == ["w2", "w3"] and wire(before) == [] and on_line() == "", f"as they change places no finger presses one: {now}, {wire(before)}")
place = sim.hit("follow", "w3")
sim.cmd({"at": 9700, "touch": [[1, place["x"] + 60, place["y"] + 60, 9600]]})
news(9750, "w6", "w2", "w3")
wait(9750, 10100)   # a longer one would pin it
check(keys()[:2] == ["w2", "w3"], f"nothing moves under a finger: {keys()}")
sim.cmd({"at": 10180, "touch": [[0, place["x"] + 60, place["y"] + 60, 10150]]})
sim.cmd({"at": 10600})
check(on_line() == "w3" and keys()[:2] == ["w2", "w3"], "nor while a key waits for its clip")
check(tells(10700, 1, "w3", ms=900), "which comes")
sim.cmd({"at": 11300})
check(light() == "speaks" and keys()[:2] == ["w2", "w3"], "nor while it plays")
sim.cmd({"at": 12000})
news(12010, "w6", "w2")
ranks(12020, "w3", "w5", *[k for k in ids if k not in ("w3", "w5")])
wait(12020, 12600)
check(keys()[:4] == ["w6", "w2", "w3", "w5"], f"after it they do: whom they have just heard behind the green ones: {keys()}")
scroll(13000, 600, 380)
sim.cmd({"at": 13800})
glass = keys()
check("w6" not in glass and under("above") == [0, 1], f"they stroke on: the green ones' light comes out above: {glass}, {bars()}")
dial(14000, glass[-1])
sound(14200, 14900, 3000)
last = keys()[-1]
dial(15000, last)
ranks(15020, last, "w3", "w5", *[k for k in ids if k not in (last, "w3", "w5")])
wait(15020, 19000)
check(last not in keys() and under("above") == [0, 1], f"the list stays where it is, and the key goes to the top from under their eyes: {keys()}")
slide(19500, False)
slide(20000, True)
check(keys()[:3] == ["w6", "w2", last], f"as they come to it, it stands at its top: {keys()}")
sim.rx(21000, [dict(t="chief.news", ids=["w1", "w6"]), dict(t="sleep")])
sim.rx(23000, [dict(t="wake")])
sim.cmd({"at": 23800})
check(keys()[:2] == ["w1", "w6"], f"and so it is as the glass is lit again: {keys()}")
ends("the order")

# Held, a key's agent is pinned to the front, and kept there over a start of the Pro. Nothing of it goes to the computer.
lines_on("a long press on a key")
def pins(): return sim.screen()["pins"]
before = len(sim.sent)
key = sim.hit("follow", "w4")
at = (key["x"] + 60, key["y"] + 60)
sim.cmd({"at": 2050, "touch": [[1, *at, 1500]]})
check(keys()[0] == "w0" and pins() == [] and button("w4")["is"] == "down", "not before its time")
sim.cmd({"at": 2150})   # no touch comes while the finger rests: the clock sees it
check(keys()[:3] == ["w4", "w0", "w1"] and pins() == ["w4"], f"pinned under the finger: {keys()}, {pins()}")
sim.cmd({"at": 3000, "touch": [[0, *at, 3000]]})
long_press(3500, *[sim.hit("follow", "w2")[k] + 60 for k in "xy"])
sim.cmd({"at": 5500})
check(keys()[:3] == ["w4", "w2", "w0"] and pins() == ["w4", "w2"] and not mic() and on_line() == "" and wire(before) == [], f"the next one behind it: {keys()}, {wire(before)}")
kept = ",".join(pins())
ends("a long press on a key")
boot("its pins after a start", dict(t="agents.begin"), *agents, dict(t="agents.end", total=len(ids), tab="desk-1"), dict(t="chief.keys", ids=ids), args=(f"pins={kept}",))
slide(900, True)
sim.cmd({"at": 1500})
check(keys()[:2] == ["w0", "w1"], f"a computer that knows no voice notes has the keys as ever: {keys()}")
sim.rx(1600, LINES)
sim.cmd({"at": 2400})
check(keys()[:3] == ["w4", "w2", "w0"] and pins() == ["w4", "w2"], f"and with them they stand where they were: {keys()}")
news(2500, "w5", "w2")
sim.cmd({"at": 3200})
check(keys()[:3] == ["w4", "w2", "w5"], f"before the green ones: {keys()}")
dial(4000, "w4")
check(mic() and on_line() == "w4", "a quick press records")
long_press(6000, *[sim.hit("follow", "w4")[k] + 60 for k in "xy"])
check(pins() == ["w4", "w2"] and not mic() and ended() == [(False, "tap")], f"and while it does, a long one ends the note: {ended()}")
ends("its pins after a start")

# ---- a talk on the light, among others ----
# Others talk on without a pause: their own turn ends all the same as they stop, and the words of the others do not undo it.
for where in ("light",):
    boot(f"others go on, {where}")
    press(1500)
    for at in range(1800, 3800, 500):
        sound(at, at + 400, 3000); sound(at + 400, at + 500, 700); word(at + 499)
    ends_at = 3800
    for at in range(3800, 6700, 300):
        sound(at, at + 300, 700)
        word(at + 299)
        if count("voice.end") and ends_at == 3800: ends_at = at + 300
    check(hushes()[:1] == ["pause"] and "resume" not in hushes()[:2], f"{where}: the computer hears of their pause, and that nothing undid it: {hushes()}")
    check(count("voice.end") >= 1 and 900 <= ends_at - 3700 <= 3200, f"{where}: and their turn is over: {ends_at - 3700} ms after their last word")
    ends(f"others go on, {where}")

# They think for seven seconds in the middle of a sentence, three times, over the end of the twenty seconds: for as long as the computer holds it, nobody hangs up on them.
def they_think(where):
    boot(f"they think, {where}")
    press(1500)
    t = 12000
    wait(1700, t)
    for k in range(4):
        sound(t, t + 900, 3000)
        word(t + 900)
        t += 900
        if k == 3: break
        for at in range(t, t + 7000, 250):
            sound(at, at + 250, 40)
            sim.rx(at + 240, [dict(t="ping")] + ([dict(t="chief.heard", hold=True)] if at >= t + 500 else []))
        t += 7000
        check(mic() and light() == "listens" and not lasts() and not overs() and not count("voice.end"), f"{where}: they think, {t} ms: {lasts()} {overs()}")
    sound(t, t + 1500, 40)
    word(t + 1500, over=True)
    check(count("voice.end") == 1 and not overs(), f"{where}: all of it is one turn")
    ends(f"they think, {where}")
they_think("light")
def talks_at(where, name):   # with a computer that says when they are through
    boot(name, dict(t="chief.ready", overs=True))
    press(1500)
def thinks_on(t, until, hold=True, level=40):
    for at in range(t, until, 250):
        sound(at, at + 250, level)
        sim.rx(at + 240, [dict(t="ping")] + ([dict(t="chief.heard", hold=True)] if hold else []))
# Behind a long talk in a loud room, with others whose words are made out all the time, a plain question ends as it does anywhere.
def others_on(t, until, words=True):
    for at in range(t, until, 300):
        sound(at, min(at + 180, until), 1400)   # not half as loud as they are, and with the breaths of a voice
        if at + 180 < until: sound(at + 180, min(at + 300, until), 40)
        sim.rx(at + 299, [dict(t="ping")] + ([dict(t="chief.heard")] if words else []))
def they_say(t, until):
    for at in range(t, until, 1000):
        sound(at, at + 800, 3000); word(at + 800)
        if at + 1000 < until: others_on(at + 800, at + 1000)
for where in ("light",):
    talks_at(where, f"after a long talk, {where}")
    others_on(1700, 2000)
    they_say(2000, 40000)
    others_on(40000, 45000)
    check(count("voice.end") >= 1, f"{where}: the long one is over")
    heard(45050)
    sim.rx(45100, [dict(t="chief.end", renews=True)])
    others_on(45400, 47000)
    ended = count("voice.end")
    they_say(47000, 49000)
    was = len(hushes())
    t = 48800
    while t < 56000 and count("voice.end") == ended: others_on(t, t + 300); t += 300
    check(t - 48800 <= 3300 and "resume" not in hushes()[was:], f"{where}: a question behind it is over {t - 48800} ms after its last word: {hushes()[was:]}")
    ends(f"after a long talk, {where}")
for where in ("light",):
    talks_at(where, f"the end in a pause, {where}")
    wait(1700, 14000)
    sound(14000, 15000, 3000); word(15000)
    thinks_on(15500, 22500)              # the twentieth second is at 21.6
    sound(22500, 23500, 3000); word(23500)
    check(mic() and light() == "listens" and not count("voice.end") and not lasts() and not overs(), f"{where}: they go on a second after the end, in the same recording")
    thinks_on(24000, 27000)
    thinks_on(27000, 28500, hold=False)
    check(not count("voice.end"), f"{where}: the computer holds no more: a moment yet")
    thinks_on(28500, 30000, hold=False)
    check(count("voice.end") == 1 and light() == "thinks" and not lasts(), f"{where}: and then that was their turn: {lasts()} {overs()}")
    ends(f"the end in a pause, {where}")
    talks_at(where, f"held for the room, {where}")
    sound(1800, 2700, 3000); word(2700); sound(2700, 3300, 40); word(3300, over=True)
    heard(3500)
    sim.rx(3600, [dict(t="chief.end", renews=True)])
    sim.cmd({"at": 3900})
    check(mic(), f"{where}: they are heard on")
    for at in range(4000, 25500, 500):   # somebody farther off, whose words the computer holds open
        sound(at, at + 500, 700)
        sim.rx(at + 480, [dict(t="ping"), dict(t="chief.heard"), dict(t="chief.heard", hold=True)])
        if at == 21000: check(talk(), f"{where}: twenty seconds")
    check(not mic() and lasts() == ["time"], f"{where}: nobody near: over, whatever is held: {lasts()} {overs()}")
    ends(f"held for the room, {where}")

# The tiles change places by themselves just before the finger lands: it is for the tile that was there.
boot("places", dict(t="agents.begin"), *agents, dict(t="agents.end", total=len(ids), tab="desk-1"), dict(t="chief.keys", ids=["w0", "w1", "w2"]))
slide(900, True)
check(keys()[:3] == ["w0", "w1", "w2"], "three tiles")
first = sim.hit("follow", "w0")
def ask(t, agent):   # its question brings it to the front
    sim.rx(t, [dict(t="needs", total=1, items=[need("q" + agent, agent, "Which one?")])])
    sim.cmd({"at": t + 40})
    check(keys()[0] == agent, f"{agent} comes first")
ask(2000, "w5")
sim.tap(2300, first)
check(sent("voice.begin")[-1]["agentId"] == "w0" and mic(), "300 ms after it the finger still means the tile it saw")
stroke_up(2600, start=694)
sim.rx(3000, [dict(t="needs", total=0, items=[])])
sim.cmd({"at": 4000})
ask(5000, "w6")
sim.tap(5600, first)
check(sent("voice.begin")[-1]["agentId"] == "w6", "half a second after it, the one that is there")
stroke_up(5900, start=694)
scroll(7000, 560, 340)
place = sim.hit("follow", keys()[0])
sim.tap(7540, place)
check(sent("voice.begin")[-1]["agentId"] == place["id"], "what they moved themselves they have seen move")
# An agent that leaves in the middle of a note takes the note with it: no microphone stays open that no tile shows.
aborts = count("voice.abort")
sim.rx(7900, [dict(t="agents.begin"), *[a for a in agents if a["id"] != place["id"]], dict(t="agents.end", total=len(ids) - 1, tab="desk-1")])
sim.cmd({"at": 8100})
check(not mic() and count("voice.abort") == aborts + 1 and not keys_say_more(), "it is discarded, without a word")
ends("the places")

# A note in a talk with Chief: the note goes first, and Chief waits. He says what he has where they are, and that is the end of it.
boot("both", dict(t="agents.begin"), *agents, dict(t="agents.end", total=len(ids), tab="desk-1"), dict(t="chief.keys", ids=["w9"]))
slide(900, True)
check(say(1200, 140, ms=3000), "Chief begins")
check(page() == "chief", "on the light")
slide(1650, True)
tile = sim.hit("follow", "w9")
sim.tap(1900, tile)
sim.cmd({"at": 2100})
check(mic() and sent("voice.begin")[-1]["agentId"] == "w9" and played() == [(140, False)] and light() == "rests", "a tap on a tile: he stops, and it is a note")
check(talk() and not overs(), "the talk waits")
sound(2100, 2500, 4000)
sound(2500, 12000, 0)
wait(12000, 24000)
check(mic() and sim.screen()["note"] == "w9" and not overs(), "as long as the note takes")
check(say(24100, 141, about="d1", ms=300), "what he has to say meanwhile is taken")
sim.cmd({"at": 24800})
check(light() == "rests" and mic() and played() == [(140, False)], "and not said over the note")
sim.tap(25000, tile)
sim.cmd({"at": 25200})
check(count("voice.end") == 1 and light() == "rests", "nor while it is on its way")
sim.rx(25400, [dict(t="voice.transcript", agentId="w9", uploadId=upload(), text="go on")])
sim.cmd({"at": 25500})
check(sends("w9") and light() == "speaks" and page() == "live", "it has gone: now he says it, on Live, as they went there")
sim.cmd({"at": 26400})
check(played()[-1] == (141, True) and overs() == ["tap"] and not mic() and page() == "live", "and nobody listens there: the talk is over with it")
order = [m["t"] if m["t"] != "chief.control" else m["op"] for m in sim.sent if m["t"] == "chief.played" or m.get("op") == "over"]
check(order[-2:] == ["chief.played", "over"], "the computer hears first that it was heard")
sim.tap(28000, sim.hit("follow", "w4"))
check(mic() and sent("voice.begin")[-1]["agentId"] == "w4", "another note")
sim.cmd({"at": 28500, "button": "press"})
check(page() == "live" and not mic() and count("voice.abort") == 1, "which the side button drops")
sim.cmd({"at": 29000, "button": "press"})
press(29500)
sound(29700, 30100, 4000)
sound(30100, 31300, 0)
check(page() == "chief" and light() == "thinks", "they say something to Chief")
slide(31400, True)
sim.tap(31800, sim.hit("follow", "w9"))
sim.cmd({"at": 32000})
check(sent("voice.begin")[-1]["agentId"] == "w9" and light() == "thinks", "and turn to an agent before he answers: he thinks on")
check(say(32100, 142, answer=True, ms=600), "his answer")
sim.cmd({"at": 32900})
check(played()[-1] == (141, True), "waits")
sound(33000, 33400, 4000)
sim.tap(33500, sim.hit("follow", "w9"))
sim.rx(33800, [dict(t="voice.transcript", agentId="w9", uploadId=upload(), text="and this")])
sim.cmd({"at": 34100})
check(light() == "speaks", "until the note has gone")
sim.cmd({"at": 35200})
check(played()[-1] == (142, True) and overs() == ["tap", "tap"] and not mic(), "and is the end of that talk")
wait(35300, 56400)
# Notes do not make a think longer.
sim.cmd({"at": 56500, "button": "press"})
press(57500)
sound(57700, 58100, 4000)
sound(58100, 59300, 0)
heard(59400)
slide(60000, True)
for t in (61500, 81500, 101500):
    sim.tap(t, sim.hit("follow", "w9"))
    wait(t + 200, t + 3000)
    sim.tap(t + 3100, sim.hit("follow", "w9"))
    sim.rx(t + 3400, [dict(t="voice.transcript", agentId="w9", uploadId=upload(), text="go on")])
    wait(t + 3500, t + 15500)
    check(light() == "thinks", "Chief thinks, whatever they say to an agent")
wait(115500, 121000)
check(light() == "rests" and not talk() and overs()[-1] == "silence", "for a minute, and no more")
ends("both at once")

# A weak port (2026-12-30: 4.60 V in place of 4.80). In the first seconds after a start the supply sinks under all that comes on: a voice that is there waits until it stands still.
boot("a weak port")
sim.cmd({"at": 900, "settling": True, "supply": [4600, 44, True]})
check(say(1000, 230, ms=600), "he has something at once")
sim.cmd({"at": 3000})
check(light() != "speaks" and not played() and not sent("supply"), "the start is not over: it waits, and is not lost")
sim.cmd({"at": 3010, "settling": False})
sim.cmd({"at": 3200})
check(light() == "speaks", "then he says it")
check([{k: v for k, v in m.items() if k != "seq"} for m in sent("supply")] == [dict(t="supply", mv=4600, volume=44, tookPower=True)], f"and the computer hears what the port gives, and why the Pro was gone: {sent('supply')}")
sim.cmd({"at": 4200})
check(played() == [(230, True)], "it was heard")
ends("a weak port")

# A talk he begins after a note: its key is seen to be as it was, then the light comes.
boot("after-a-note", dict(t="agents.begin"), *agents, dict(t="agents.end", total=len(ids), tab="desk-1"), dict(t="chief.keys", ids=["w9"]))
slide(900, True)
tile = sim.hit("follow", "w9")
sim.tap(1200, tile)
sound(1300, 1800, 3000)
sim.tap(1900, tile)
sim.rx(2200, [dict(t="voice.transcript", agentId="w9", uploadId=upload(), text="go on")])
check(say(2300, 143, ms=600), "he has something")
sim.cmd({"at": 3000})
check(page() == "live" and sends("w9") and light() == "rests", "their note has gone: they see it")
sim.cmd({"at": 3500})
check(page() == "chief" and light() == "speaks", "then he begins")
sim.cmd({"at": 4300})
press(4900)
sim.cmd({"at": 5700})
check(page() == "live" and overs() == ["tap"], "and Live is back after it")
ends("a talk after a note")

# The grid follows the finger, settles on whole rows, and keeps its place; the apps above it slide on their own.
many = [dict(agents[i % 2], id=f"a{i}", name=f"Worker {i:02d}", host=f"app-{i // 3 + 1}") for i in range(24)]
APPS = ["Payments", "Search", "Accounts", "Infrastructure", "Mobile", "Devices", "Catalog", "Billing"]
line = dict(t="apps", shown="", apps=[dict(id=f"app-{k + 1}", name=name, count=3, waiting=0, working=0) for k, name in enumerate(APPS)])
def line_of(): return [h["id"] for h in sim.screen()["hits"] if h["action"] == "pick_app"]   # what of the line is on the glass, "" All
roster = [dict(t="agents.begin"), *many, dict(t="agents.end", total=len(many), tab="desk-1")]
boot("grid", *roster, dict(t="chief.keys", ids=[a["id"] for a in many[:9]]))
slide(900, True)
first = keys()
check(len(first) == 9, "nine tiles")
check(sim.screen()["shade"] == 0, "at rest the plate throws no shadow on them")
sim.cmd({"at": 1260, "touch": [[1, 330, 550, 1200], [1, 330, 440, 1260]]})
capture("23-scrolling")
check(sim.screen()["shade"] == 255 and not keys(), "under a finger they go in under its edge, and none is there to press")
sim.cmd({"at": 1400, "touch": [[1, 330, 108, 1300], [1, 330, 108, 1390], [0, 330, 108, 1400]]})
sim.cmd({"at": 1760})
check(len(keys()) == 9 and keys()[:3] == first[6:] and sim.screen()["shade"] == 0, "two rows on, the last one stays for context")
scroll(1800, 110, 570)
check(keys() == first, "and back")
# A quick flick goes on by itself, and a finger on it holds it and presses nothing.
sim.cmd({"at": 2400, "touch": [[1, 330, 560, 2330], [1, 330, 480, 2350], [1, 330, 400, 2370], [1, 330, 320, 2390], [0, 330, 320, 2400]]})
sim.cmd({"at": 2610, "touch": [[1, 330, 300, 2480]]})
def names(): return sorted((r["text"], r["y"]) for r in sim.screen()["runs"] if r.get("text", "").startswith("Worker"))
held = names()
sim.cmd({"at": 2690})
check(names() == held and not keys() and not mic(), f"it stands still under the finger: {held}, {names()}")
sim.cmd({"at": 2700, "touch": [[0, 330, 300, 2700]]})
check(not mic() and not count("voice.begin"), "which means none of them")
sim.cmd({"at": 3060})
check(len(keys()) == 9 and not set(first[:6]) & set(keys()), "and goes on to a whole row")
place = keys()
check(line_of() == [""] and "All" in texts(sim.screen()), f"with no apps told the line is All alone: {line_of()}")
sim.rx(3070, [line])
sim.cmd({"at": 3090})
grid = tiles()
check(line_of()[:4] == ["", "app-1", "app-2", "app-3"] and "app-8" not in line_of() and keys() == place, f"then it has all of them, and the grid stays: {line_of()}")
sim.rx(3100, [dict(FIXTURE[1], items=[dict(FIXTURE[1]["items"][0], id="desk-9", name="Deskwork", agents=3, agentIds=["a1", "a2", "a3"], panes=3)])])
sim.cmd({"at": 3150})
check("Deskwork" not in texts(sim.screen()) and line_of()[:2] == ["", "app-1"] and keys() == place, "a tab of the window is nowhere on Live")
sim.cmd({"at": 3360, "touch": [[1, 630, 45, 3200], [1, 365, 45, 3280], [1, 120, 45, 3340], [0, 120, 45, 3360]]})
sim.cmd({"at": 3440})
capture("24-apps")
names = [h for h in sim.screen()["hits"] if h["action"] == "pick_app"]
check(names[0]["x"] == 0 and names[-1]["x"] + names[-1]["w"] == 720, "they slide from one edge of the glass to the other")
check(not sim.hit("pick_app", "app-1") and sim.hit("pick_app", "app-5") and keys() == place, "later apps come, the grid stays")
sim.tap(3650, sim.hit("pick_app", "app-5"))
sim.cmd({"at": 3820})
check(set(keys()) == {"a12", "a13", "a14"} and tiles() == grid[:3], "a tap shows that app, at the same size")
sim.cmd({"at": 4000, "touch": [[1, 100, 45, 3850], [1, 390, 45, 3910], [1, 660, 45, 3970], [0, 660, 45, 4000]]})
press(4060, 50, 40)
sim.cmd({"at": 4200})
check(keys() == place, "All is back where it was")
sim.tap(4300, sim.hit("pick_app", "app-1"))
sim.cmd({"at": 4510})
slide(4700, False)
home("a swipe right from an app is the light too")
slide(5100, True)
check(keys() == ["a0", "a1", "a2"] and sim.hit("pick_app", "app-1"), "the app is still chosen at the next visit")
sim.rx(5300, [dict(t="chief.keys", ids=[a["id"] for a in reversed(many)])])
sim.cmd({"at": 5400})
check(keys() == ["a2", "a1", "a0"], "an app has the same order as All")
sim.rx(5500, [dict(t="needs", total=1, items=[need("pay", "a0", "Ship checkout?")])])
sim.cmd({"at": 5600})
check(sim.hit("follow", "a0")["x"] == 12, "a question comes first inside an app")
sim.rx(5700, [dict(t="needs", total=0, items=[])])
sim.cmd({"at": 5800})
check(keys() == ["a2", "a1", "a0"], "and gives its place back")
check(not count("app.pick") and not count("agent.open") and not count("tab.open"), "and the computer hears of none of it")
ends("the grid")

# A key goes in under a finger at once, and comes up in a tenth of a second. Whoever strokes or swipes from it has not pressed it. A note waits for its second press, however long.
boot("a press", *roster, line, dict(t="chief.keys", ids=[a["id"] for a in many[:9]]))
slide(900, True)
x, y = [sim.hit("follow", "a4")[k] + 100 for k in "xy"]
def depth(t, *touch): sim.cmd({"at": t, "touch": list(touch)}); return button("a4")["is"]
check(button("a4")["is"] == "up" and depth(1310, [1, x, y, 1300]) == "down", "down at once")
check(depth(1500, [1, x + 5, y + 5, 1490]) == "down", "for as long as the finger is on it")
check(depth(1580, [1, x + 40, y + 5, 1550]) == "half" and depth(1700, [1, x + 120, y + 5, 1690]) == "up", "a finger that goes on is none of its: it comes up")
sim.cmd({"at": 1900, "touch": [[0, x + 120, y + 5, 1890]]})
check(not mic() and page() in ("live", "chief"), "and nothing is pressed")
if page() == "chief": slide(2300, True)
check(depth(3010, [1, x, y, 3000]) == "down" and depth(3100, [1, x, y - 60, 3090]) == "" and not mic(), "a stroke takes the grid along, and no key is under it")
sim.cmd({"at": 3300, "touch": [[0, x, y - 60, 3290]]})
scroll(3700, 100, 600)
check(button("a4")["is"] == "up" and not mic() and keys()[4] == "a4", "back in place, and up")
sim.tap(4300, sim.hit("follow", "a4"))
sim.cmd({"at": 4600})
check(mic() and talks_on("a4") and button("a4")["is"] in ("down", "ring"), "pressed, it stays down, and has the light")
wait(4600, 24900)
check(mic() and talks_on("a4"), "a note stays open through any silence")
sound(25000, 25500, 2700)
sound(25500, 27800, 0)
check(mic() and not count("voice.end") and not count("voice.abort"), "and through any pause")
sim.tap(27900, sim.hit("follow", "a4"))
check(count("voice.end") == 1, "until its second tap")
ends("a press")

# The line over Live: All, then the apps that have agents, our own first (the owner, 2026-12-30). Everybody of every app is in the library, so a tap filters at once and asks for nothing.
WITH_LIBRARY = dict(FIXTURE[0], features=FIXTURE[0]["features"] + ["player", "player.library"])
def apps_of(who): return dict(t="apps", shown="", apps=[dict(id=k, name=name, count=n, waiting=0, working=0) for k, name in (("harness", "Harness"), ("codex", "Codex"), ("orca", "Orca"))
                                                        if (n := sum(1 for one in who if one[1] == ("" if k == "harness" else k)))])
def sweeps(t, who):   # the Pro has asked for the library, and gets it, twelve to a page, as often as it asks
    told = None
    while (ask := sent("player.library.get")[-1])["request"] != told:
        told = ask["request"]
        page = who[ask["offset"]:ask["offset"] + 12]
        t += 20
        sim.rx(t, [dict(t="player.library", request=ask["request"], offset=ask["offset"], total=len(who), machines=1,
                        rows=[dict(id=k, machineId="sim-mac-1", name=name, engine="codex", status="idle", ageSeconds=9, **(dict(app=app, caps="sv") if app else {})) for k, app, name in page])])
        sim.cmd({"at": t + 70})
        t += 70
    return t
everybody = [(f"t{i}", "", f"Checkout {i}") for i in range(14)] + [("c1", "codex", "Launch notes"), ("c2", "codex", "Prices"), ("o1", "orca", "Release")]
sim = Sim("apps")
sim.cmd({"at": 0, "host": True})
sim.cmd({"at": 0})
sim.rx(300, [WITH_LIBRARY, *READY, *LINES, apps_of(everybody), dict(t="chief.keys", ids=["c2", "t3"])])
sim.cmd({"at": 1000})
check(hello_of(sim).get("appFilter") == "all", "the Pro says that it holds the agents of every app")
sweeps(1000, everybody)
slide(1500, True)
check(line_of() == ["", "harness", "codex", "orca"] and {"All", "Tim", "Codex", "Orca"} <= set(texts(sim.screen())) and "Harness" not in texts(sim.screen()), f"All, then the apps, our own first and by its name: {line_of()}")
check(keys()[:2] == ["c2", "t3"] and len(keys()) == 9, f"all of them together, in their one order: {keys()}")
def pick(t, app):
    sim.tap(t, sim.hit("pick_app", app))
    sim.cmd({"at": t + 100})
before = len(sim.sent)
pick(2000, "codex")
check(keys() == ["c2", "c1"], f"an app shows its own at once: {keys()}")
pick(2400, "orca")
check(keys() == ["o1"], f"and the next one its: {keys()}")
pick(2800, "harness")
check(keys()[0] == "t3" and len(keys()) == 9 and all(k[0] == "t" for k in keys()), f"and Tim everybody of every tab: {keys()}")
pick(3200, "codex")
check([m["t"] for m in sim.sent[before:] if m["t"] not in ("pong", "chief.control")] == [] and {m["op"] for m in sim.sent[before:] if m["t"] == "chief.control"} <= {"seen", "screen"}, f"and the computer is asked for nothing: {sim.sent[before:]}")
dial(3600, "c1")
sim.cmd({"at": 3800})
check(begun()[-1] == ("@chief", "c1") and mic() and talks_on("c1"), "a press there is a note to that agent, as anywhere")
stroke_up(3900, start=694)
# One of them goes as another comes: the counts are the same, and the list says only that something is new.
asks = count("player.library.get")
everybody = [one for one in everybody if one[0] != "c2"] + [("c3", "codex", "Refunds")]
sim.rx(4500, [apps_of(everybody)])
sim.cmd({"at": 4600})
check(count("player.library.get") == asks + 1 and keys() == ["c2", "c1"], "the Pro asks at once who they are")
at = sweeps(4600, everybody)
sim.cmd({"at": at + 40})
check(set(keys()) == {"c1", "c3"}, f"and has them: {keys()}")
sim.rx(5000, [apps_of(everybody)])   # a list that is only on its way changes nothing
sim.cmd({"at": 5050})
check(set(keys()) == {"c1", "c3"} and line_of() == ["", "harness", "codex", "orca"], "the chosen one stays chosen")
sweeps(5100, everybody)
everybody = [one for one in everybody if one[1] != "codex"]
sim.rx(5500, [apps_of(everybody)])
sim.cmd({"at": 5600})
check(line_of() == ["", "harness", "orca"] and len(keys()) == 9, f"its last agent has gone, and so has the app: All again: {line_of()}")
sweeps(5600, everybody)
everybody = [one for one in everybody if not one[1]]
sim.rx(6000, [dict(t="apps", shown="", apps=[])])
sim.cmd({"at": 6100})
check(line_of() == [""], f"with one app there is nothing to choose: {line_of()}")
slide(6300, False)
home("and a swipe right is the light")
ends("the apps")

# The library spans the person's computers. All of them are there to scroll through, up to the 250 that the Pro has room for.
for total, working in ((172, 25), (100, 100), (290, 60)):
    sim = Sim(f"library-{total}")
    sim.cmd({"at": 0, "host": True})
    sim.cmd({"at": 0})
    sim.rx(300, [WITH_LIBRARY, *READY, FIXTURE[1]])
    sim.cmd({"at": 1000})
    active = {i * (total - 1) // (working - 1) for i in range(working)}
    library = [dict(id=f"w{i}", name=f"Task {i}", engine="codex", machineId=f"m{i % 4}",
                    status="working" if i in active else "idle", ageSeconds=40 + 17 * i) for i in range(total)]
    t = 1000
    for step in range((total + 5) // 6):
        ask = sent("player.library.get")[-1]
        start = min(ask["offset"], total - 6)
        check(start == min(step * 6, total - 6), "the computer clamps the last page")
        t += 20
        sim.rx(t, [dict(t="player.library", request=ask["request"], offset=start, total=total, machines=4,
                        rows=library[start:start + 6])])
    t += 500
    sim.cmd({"at": t})
    slide(t, True)
    seen = set()
    for step in range(90):
        t += 540
        now = set(keys())
        check(0 < len(now) <= 9, "a grid of nine")
        if now <= seen:
            break
        seen |= now
        scroll(t, 500, 180)
    check(len(seen) == min(total, 250) and len(seen & {library[i]["id"] for i in active}) == working,
          f"{total} agents, {working} at work: every one the roster holds is there")
    ends("the library")

# Whether people talk near it while nobody records: a word to the computer as it begins and as it ends, and nothing else of it. Nothing on the glass, no touch, and a
# dark one tells it too.
def voices(): return [m["by"] for m in sent("chief.control") if m["op"] == "voices"]


sim = Sim("voices")
sim.cmd({"at": 0, "host": True, "room": True})
sim.cmd({"at": 0})
sim.rx(300, FIXTURE[:1])
sim.cmd({"at": 2000})
check(not voices(), "nobody is told where Chief is not")
sim.rx(2100, READY)
sim.cmd({"at": 2400})
check(voices() == ["on"], f"as he comes and they talk, he is told: {voices()}")
sim.cmd({"at": 9000})
before = (page(), light(), sim.screen()["hits"])
check(voices() == ["on"], "and once")
sim.cmd({"at": 9100, "room": False})
sim.cmd({"at": 10200})
check(voices() == ["on", "off"] and (page(), light(), sim.screen()["hits"]) == before, f"and as it ends, with nothing on the glass: {voices()}")
sim.rx(11000, [dict(t="chief.ready")])
sim.cmd({"at": 12000})
check(voices() == ["on", "off"], "one who comes anew where nobody talks is told nothing")
sim.rx(12100, [dict(t="sleep")])
sim.cmd({"at": 12300})
sim.cmd({"at": 13000, "room": True})
sim.cmd({"at": 15000})
check(voices() == ["on", "off", "on"] and not [m for m in ops() if m != "voices"], f"which it tells as well, and is no touch: {ops()}")
check(sim.screen()["dark"], "and stays dark")
sim.rx(15500, [dict(t="chief.ready")])
sim.cmd({"at": 17000})
check(voices() == ["on", "off", "on", "on"], "another Chief is told anew")
sim.rx(17100, [dict(t="chief.gone")])
sim.cmd({"at": 17300, "room": False})
sim.cmd({"at": 19000})
check(voices()[4:] == [], "while he is gone nobody is told")
sim.rx(19100, [dict(t="chief.ready")])
sim.cmd({"at": 21000})
check(voices()[4:] == ["off"], "and what ended meanwhile he is told as he is back")
sim.cmd({"at": 21100, "room": True})
sim.cmd({"at": 23000, "host": False})
sim.cmd({"at": 60000})
known = len(voices())
check(voices()[4:] == ["off", "on"], "they talk again")
sim.cmd({"at": 60100, "host": True})
sim.cmd({"at": 63000})
sim.rx(63100, FIXTURE[:1])
sim.rx(63300, READY)
sim.cmd({"at": 65000})
check(voices()[known:] == ["on"], f"after the cable was out he is told again: {voices()}")
ends("voices")

# And that is all of it: the same minute with people who talk near it and with nobody differs in two words to the computer, on and off, and in nothing else.
def minute(name, talk):
    global sim
    sim = Sim(name)
    sim.cmd({"at": 0, "host": True})
    sim.cmd({"at": 0})
    sim.rx(300, FIXTURE[:1])
    sim.rx(500, READY)
    wait(1000, 5000)
    sim.cmd({"at": 5000, "room": talk})
    wait(5100, 40000)
    sim.cmd({"at": 40000, "room": False})
    wait(40100, 60000)
    ends(name)
    return sim.sent, sim.sounds


(quiet, no_sound), (busy, sounds) = minute("nobody near", False), minute("people near", True)
words = [m for m in busy if m.get("op") == "voices"]
bare = [{k: v for k, v in m.items() if k not in ("seq", "id")} for m in words]
check(bare == [{"t": "chief.control", "op": "voices", "by": by} for by in ("on", "off")], f"on and off, and no more in either: {words}")
unnumbered = lambda all: [{k: v for k, v in m.items() if k != "seq"} for m in all if m.get("op") != "voices"]
check(unnumbered(busy) == unnumbered(quiet), "everything else it sends is the same")
check(not sounds and not no_sound, f"and no sound goes: {len(sounds)} frames")

# 8. A fault: a heap read past its block, in the middle of an answer, ends the sim with one line that says so and
# nothing of the answer it cut, so the driver's first read is the fault.
sim = Sim("asan")
sim.p.stdin.write(b'{"probe": "asan"}\n')
sim.p.stdin.close()
code = sim.p.wait(timeout=5)
lines = sim.p.stdout.read().split(b"\n")
with open(sim.stderr, encoding="utf-8", errors="replace") as f:
    err = f.read()
check(lines == [b'{"tx":[],"next":null,"drawn":false,"fault":"sanitizer"}', b""],
      f"the only line names the fault: {lines}")
check(code != 0, f"a fault exits non-zero: {code}")
check("AddressSanitizer" in err, "stderr names AddressSanitizer")

# 9. Tasks the sim cannot schedule: a sleep outside the hello task, a second task. Each ends the sim at once with
# its name, never a silent hang or a run that differs from the last.
for probe, why in (("delay", "vTaskDelay outside the hello task"), ("task", "a second xTaskCreate")):
    sim = Sim(probe)
    sim.p.stdin.write(json.dumps({"probe": probe}).encode() + b"\n")
    sim.p.stdin.close()
    try:
        code = sim.p.wait(timeout=5)
    except subprocess.TimeoutExpired:
        sim.p.kill()
        code = sim.p.wait()
    with open(sim.stderr, encoding="utf-8", errors="replace") as f:
        err = f.read()
    check(code == 2 and f"pro_sim: {why}" in err, f"{probe} ends the sim with \"{why}\": exit {code}, {err!r}")

if failures:
    sys.exit(f"test_pro_sim: {len(failures)} failed")
print("test_pro_sim: hello, idle tick, pick, screen, png, Chief's light and voice, Live, library and faults ok")
PY

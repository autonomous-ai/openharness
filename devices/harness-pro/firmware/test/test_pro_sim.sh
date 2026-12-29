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
import base64, json, os, re, select, struct, subprocess, sys
from PIL import Image

sim_bin, fixture_path, out, fw = sys.argv[1:5]
with open(fixture_path, encoding="utf-8") as f:
    FIXTURE = [json.loads(line) for line in f if line.strip()]
RING_AT = next(i for i, m in enumerate(FIXTURE) if m["t"] == "agents.begin")
RING = [m for m in FIXTURE if m["t"] == "agent"]
failures = []


def check(ok, what):
    if not ok:
        failures.append(what)
        print(f"test_pro_sim: FAIL {what}", file=sys.stderr)


def crc16(data):   # CRC-16/CCITT-FALSE, as cable_frame.c
    crc = 0xFFFF
    for b in data:
        crc ^= b << 8
        for _ in range(8):
            crc = ((crc << 1) ^ 0x1021) & 0xFFFF if crc & 0x8000 else (crc << 1) & 0xFFFF
    return crc


def frame(msg):   # one JSON frame, as cable_frame_encode writes it
    payload = json.dumps(msg, ensure_ascii=False).encode()
    body = bytes([1, 1]) + struct.pack("<H", len(payload)) + payload
    return b"\xa5\x48" + body + struct.pack("<H", crc16(body))


class Sim:
    def __init__(self, name, *args):
        self.stderr = os.path.join(out, name + ".stderr")
        with open(self.stderr, "wb") as err:
            self.p = subprocess.Popen([sim_bin, *args], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=err)
        self.buf = b""
        self.seq = 0
        self.sent = []   # the JSON messages the Pro wrote, in order
        self.drawn = None   # the screen the last answer that drew carried

    def line(self):
        while b"\n" not in self.buf:
            ready, _, _ = select.select([self.p.stdout], [], [], 5)   # the answer bound
            if not ready:
                self.p.kill()
                sys.exit("test_pro_sim: no answer within 5 s")
            chunk = os.read(self.p.stdout.fileno(), 1 << 16)
            if not chunk:
                return None
            self.buf += chunk
        raw, self.buf = self.buf.split(b"\n", 1)
        return json.loads(raw)   # one valid JSON line of valid UTF-8, whatever the Pro drew (Review Focus 4)

    def cmd(self, c):
        self.p.stdin.write(json.dumps(c).encode() + b"\n")
        self.p.stdin.flush()
        a = self.line()
        if a is None:
            sys.exit(f"test_pro_sim: the sim exited on {c}")
        if "tx" in a:
            check(a["fault"] is None, f"no fault on {c}")
            # The screen goes with the answer that drew it, so no later command's change is read as its face.
            check(("screen" in a) == a["drawn"], f"an answer carries a screen exactly when it drew: {list(c)} at {c['at']}")
            if "screen" in a:
                self.drawn = a["screen"]
            for b64 in a["tx"]:
                raw = base64.b64decode(b64)
                n = struct.unpack("<H", raw[4:6])[0]
                check(raw[:2] == b"\xa5\x48" and len(raw) == n + 8 and
                      struct.unpack("<H", raw[6 + n:])[0] == crc16(raw[2:6 + n]), "a tx is one whole frame")
                if raw[3] == 1:
                    self.sent.append(json.loads(raw[6:6 + n]))
        return a

    def rx(self, at, msgs):   # each frame one read of the link, numbered as the daemon numbers a Pro's frames
        for m in msgs:
            a = self.cmd({"at": at, "rx": base64.b64encode(frame(dict(m, seq=self.seq))).decode()})
            self.seq += 1
        return a

    def screen(self):
        return self.cmd({"screen": True})

    def hit(self, action, hit_id=None):
        return next((h for h in self.screen()["hits"] if h["action"] == action and hit_id in (None, h["id"])), None)

    def tap(self, at, hit):
        x, y = hit["x"] + hit["w"] // 2, hit["y"] + hit["h"] // 2
        return self.cmd({"at": at + 80, "touch": [[1, x, y, at], [0, x, y, at + 80]]})


sim = Sim("pro")

# 1. Hello: the Pro greets a host that drives the port, with the capabilities pro_cable.c names.
answers = [sim.cmd({"at": 0, "host": True}), sim.cmd({"at": 260})]   # its next turn is at most 251 ms away: at 260
hello = next((m for m in sim.sent if m.get("t") == "hello"), {})
check(hello.get("board") == "pro", f"the hello names board pro: {hello}")
check(hello.get("chief") == "v4" and "played" not in hello, f"the hello says chief v4: {hello}")
caps = {"swarms": "members-v1", "recap": "long-v1", "activity": "steps-v1", "stats": "turn-v1", "player": "library-v1",
        "ota": "v1", "appFilter": "v1", "questionTier": "v1", "appCards": "v1", "needs": "v1"}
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
check(sim.drawn==screen and len(screen["stack"])==1,"app opens in Live")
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
ground = 0x03060B
want = ((ground >> 19 & 31) * 255 // 31, (ground >> 10 & 63) * 255 // 63, (ground >> 3 & 31) * 255 // 31)
with Image.open(png) as im:
    im.load()
    check(im.format == "PNG" and im.mode == "RGB" and im.size == (720, 720), f"png writes a 720 x 720 RGB PNG: {im}")
    check(im.getpixel((0, 0)) == want, f"the png's ground is the room's: {im.getpixel((0, 0))} != {want}")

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
READY = [dict(t="chief.ready"), dict(t="chief.light", waiting=0), dict(t="chief.keys", ids=[])]


def boot(name, *frames):   # a Pro on the cable of a computer that runs Chief
    global sim
    sim = Sim(name)
    sim.cmd({"at": 0, "host": True})
    sim.cmd({"at": 0})
    sim.rx(300, FIXTURE[:1])
    sim.rx(500, [*READY, *frames])
    sim.cmd({"at": 800})


def ends(what):
    sim.p.stdin.close()
    check(sim.p.wait(timeout=5) == 0, what + " exits cleanly")


def light(): return sim.screen()["light"]
def page(): return sim.screen()["page"]
def mic(): return sim.screen()["mic"]
def sent(kind): return [m for m in sim.sent if m["t"] == kind]
def count(kind): return len(sent(kind))
def ops(): return [m["op"] for m in sent("chief.control") if m["op"] not in ("pause", "resume")]   # what touches asked of Chief
def hushes(): return [m["op"] for m in sent("chief.control") if m["op"] in ("pause", "resume")]   # the pauses in what they say
def upload(): return sent("voice.begin")[-1]["uploadId"]
def small(): return sorted(h["arg"] for h in sim.screen()["hits"] if h["action"] == "chief" and h["y"] > 576)


def colour():   # the light as the eye sees it, from the pixels of its ring
    path = os.path.join(out, "light.png")
    sim.cmd({"png": path})
    with Image.open(path) as pic:
        ring = pic.convert("RGB").crop((177, 173, 543, 539)).tobytes()
    lit = [ring[i:i + 3] for i in range(0, len(ring), 3) if max(ring[i:i + 3]) > 110]
    if len(lit) < 500:
        return "off"
    r, g, b = (sum(p[k] for p in lit) / len(lit) for k in range(3))
    return "amber" if r > b + 40 else "green" if g > r + 40 and g > b + 20 else "blue" if b > r + 40 else "silver"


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


def tap_small(t, i):   # the i-th small light, from 1
    h = next(h for h in sim.screen()["hits"] if h["action"] == "chief" and h["arg"] == 8 + i - 1)
    press(t, h["x"] + h["w"] // 2, h["y"] + h["h"] // 2)


def hold_light(t):   # past half a second, a little unsteady, then lifted
    sim.cmd({"at": t + 600, "touch": [[1, 360, 354, t], [1, 364, 355, t + 300], [1, 362, 353, t + 600]]})
    sim.cmd({"at": t + 760, "touch": [[1, 360, 351, t + 700], [0, 360, 351, t + 760]]})


def stroke_up(t, start=470):
    sim.cmd({"at": t + 200, "touch": [[1, 360, start, t], [1, 362, start - 70, t + 90], [1, 366, start - 170, t + 170],
                                      [0, 366, start - 170, t + 200]]})


def slide(t, left):
    x, y = (610, 110) if left else (110, 610)
    sim.cmd({"at": t + 160, "touch": [[1, x, 330, t], [1, 360, 330, t + 80], [0, y, 330, t + 160]]})
    sim.cmd({"at": t + 200})


def sound(t, until, level):   # what the room and the person sound like to the microphone, as 10 ms blocks
    block = base64.b64encode(struct.pack("<hh", -level, level) * 80).decode()
    for at in range(t, until, 10):
        sim.cmd({"at": at, "pcm": block})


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


def say(t, ident, answer=False, listen=False, ms=200):   # a clip, from its chief.say to its last byte
    sim.rx(t, [dict(t="chief.say", id=ident, answer=answer, listen=listen)])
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
    check(page() in ("off", "chief", "waiting") and any(r["w"] == 366 for r in sim.screen()["runs"]), what + ": the light was on the glass before the cable")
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
check(page() == "chief" and colour() == "amber" and small() == [8], "the unlock shows what waits")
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
sim.cmd({"at": 100})
check(page() == "chief" and colour() == "blue", "lit as soon as Chief is there")
ends("a greeted boot")

# A talk: the touch, the microphone, the think, the answer, the microphone again, the silence.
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
still = pixels()
press(1000)
check(mic() and light() == "listens" and count("voice.begin") == 1, "a tap opens the microphone as the finger leaves")
begin = sent("voice.begin")[0]
check(begin["agentId"] == "@chief" and not {"focusId", "proposalId", "replyId"} & set(begin), f"the words are Chief's: {begin}")
sim.cmd({"at": 1300})
check(pixels() != still and colour() == "blue", "the light moves as it listens")
wordless("listening")
capture("02-listening")
sound(1310, 2100, 4000)
sound(2100, 2500, 0)
check(not hushes(), "a breath is no pause")
sound(2500, 2900, 0)
check(mic() and not count("voice.end") and hushes() == ["pause"], "a short pause is still the person's, but the computer may begin on it")
sound(2900, 3400, 4000)
check(hushes() == ["pause", "resume"], "they go on: told once")
sound(3400, 4200, 0)
check(mic() and hushes() == ["pause", "resume", "pause"], "again")
sound(4200, 4600, 0)
check(count("voice.end") == 1 and not mic() and light() == "thinks", "a full pause ends the words once, and the light thinks")
check(hushes() == ["pause", "resume", "pause"], "what was begun on the last pause stands")
wordless("thinking")
capture("03-thinking")
heard(4700)
sim.cmd({"at": 4800})
check(light() == "thinks", "the words are in: the light thinks on")
check(say(5000, 7, answer=True, listen=True, ms=400), "the answer is taken")
sim.cmd({"at": 5100})
check(light() == "speaks" and not mic() and not played(), "Chief speaks, the microphone shut")
wordless("speaking")
capture("04-speaking")
sim.cmd({"at": 5550})
check(played() == [(7, True)] and count("voice.begin") == 1, "the clip reached its end, told once, before the microphone")
sim.cmd({"at": 5750})
check(mic() and count("voice.begin") == 2, "then the microphone opens with no touch")
last = [m["t"] for m in sim.sent if m["t"] in ("chief.ack", "chief.played", "voice.begin")]
check(last[-3:] == ["chief.ack", "chief.played", "voice.begin"], f"in that order: {last}")
wait(6000, 24600)
check(mic(), "nineteen seconds of silence are the person's to think")
wait(24600, 26000)
check(not mic() and light() == "rests" and count("voice.abort") == 1 and count("voice.end") == 1,
      "after twenty it closes, and nothing empty is sent")
wordless("closed")
# The same talk by touch alone: a second tap ends the words, whatever the room sounds like.
press(26500)
sound(26700, 27000, 200)
press(27100)
check(count("voice.end") == 2 and light() == "thinks", "a tap while it listens ends the words")
press(27400)
stroke_up(27700)
check(light() == "thinks" and count("voice.begin") == 3 and not ops(), "a think takes no tap and no stroke")
heard(28000)
sim.rx(28100, [dict(t="chief.end")])
check(light() == "rests" and not played()[1:], "nothing to say: the light rests")
press(28500)
wait(28700, 47600)
sound(47600, 48900, 4000)
sound(48900, 50200, 0)
check(count("voice.end") == 3, "a word begun in the last tenth of a second is heard to its end")
sim.rx(50300, [dict(t="chief.end")])
check(light() == "rests", "chief.end ends the wait though the note's own answer was lost")
press(50700)
check(mic() and count("voice.begin") == 5, "and the next tap talks at once")
ends("the talk")

# Amber: a tap asks for what waits, a small light for that one, a stroke up puts it off.
boot("amber")
for waiting, lights in ((1, 0), (2, 1), (3, 2), (6, 5), (9, 5), (49, 5)):
    sim.rx(900, [dict(t="chief.light", waiting=waiting)])
    check(colour() == "amber" and small() == [8 + i for i in range(lights)], f"{waiting} wait: amber, {lights} small lights")
    if waiting == 6:
        capture("05-amber")
for bad in (50, -1, 1.5, "3", None):
    sim.rx(950, [dict(t="chief.light", waiting=bad)])
check(len(small()) == 5, "a count that is no count changes nothing")
sim.rx(1000, [dict(t="chief.light", waiting=4)])
wordless("amber")
press(1200)
check([(m["op"], m["id"]) for m in sent("chief.control")] == [("next", 0)] and light() == "thinks" and not count("voice.begin"),
      "a tap on amber asks for it, at once and without the microphone")
check(colour() == "amber" and not small(), "it thinks in amber, and the small lights wait")
press(1400)
check(ops() == ["next"], "asking twice is asking once")
check(say(1600, 20, listen=True), "what a touch asked for is taken")
sim.cmd({"at": 1700})
check(light() == "speaks" and colour() == "amber", "Chief brings the decision")
sim.cmd({"at": 2200})
check(mic() and played() == [(20, True)], "and listens for the call")
stroke_up(2400)
check(count("voice.abort") == 1 and light() == "rests" and ops() == ["next"], "a stroke up while it listens only discards")
tap_small(2900, 3)
check(sent("chief.control")[-1] == dict(t="chief.control", op="next", id=3) and light() == "thinks", "the third small light asks for the third")
sim.rx(3100, [dict(t="chief.end")])
stroke_up(3300)
check(ops() == ["next", "next", "later"] and light() == "rests" and colour() == "amber",
      "a stroke up on amber puts it off, and the count is the computer's to change")
sim.rx(3600, [dict(t="chief.light", waiting=3)])
check(len(small()) == 2, "one small light less")
stroke_up(3800, start=690)
check(ops().count("later") == 2, "the stroke may start under the light")
sim.cmd({"at": 4400, "touch": [[1, 360, 400, 4200], [1, 470, 330, 4300], [0, 560, 290, 4400]]})
sim.cmd({"at": 4700, "touch": [[1, 360, 330, 4500], [1, 360, 430, 4600], [0, 360, 520, 4700]]})
check(ops().count("later") == 2 and light() == "rests" and page() == "chief", "a slant, a swipe right and a stroke down are nothing")
check(say(4900, 21, listen=True, ms=2000), "Chief speaks first")
sim.cmd({"at": 5100})
stroke_up(5200)
check(ops()[-2:] == ["stop", "later"] and light() == "rests", "a stroke up while Chief tells it cuts it off and puts it off")
sim.cmd({"at": 5700})
check(played()[-1] == (21, False) and not mic(), "the clip did not reach its end, and no microphone opens for it")
# A tap means the light the person saw.
sim.rx(6000, [dict(t="chief.light", waiting=0)])
check(colour() == "blue" and not small(), "none waits: blue")
sim.cmd({"at": 6100, "touch": [[1, 360, 330, 6100]]})
sim.rx(6150, [dict(t="chief.light", waiting=1)])
sim.cmd({"at": 6200, "touch": [[0, 360, 330, 6200]]})
check(mic() and ops().count("next") == 2, "blue under the finger: a talk, though amber came before the lift")
stroke_up(6500)
sim.cmd({"at": 7000, "touch": [[1, 360, 330, 7000]]})
sim.rx(7050, [dict(t="chief.light", waiting=0)])
sim.cmd({"at": 7100, "touch": [[0, 360, 330, 7100]]})
check(ops().count("next") == 3 and not mic(), "amber under the finger: the decision, though it went before the lift")
ends("amber")

# Chief speaks first: never over the person, and any touch cuts it off.
boot("first")
sim.cmd({"at": 1000, "touch": [[1, 360, 330, 1000]]})
check(not say(1100, 30), "not under a finger")
sim.cmd({"at": 1200, "touch": [[0, 360, 330, 1200]]})
check(mic() and not say(1400, 31), "not while the person talks")
sound(1500, 1900, 4000)
press(2000)
check(light() == "thinks" and not say(2100, 32), "not while they wait for their own answer")
check(light() == "thinks" and say(2200, 33, answer=True), "which is still taken after it")
check(not say(2250, 34), "not over a clip")
sim.cmd({"at": 2600})
check(played() == [(33, True)] and light() == "rests" and not mic(), "an answer that does not ask leaves the microphone shut")
check(not say(2700, 35, answer=True), "an answer nobody waits for is not taken")
check(say(2800, 36, listen=True, ms=1000), "at rest it is")
sim.cmd({"at": 3000})
press(3100)
check(ops() == ["stop"] and mic() and light() == "listens", "a tap while Chief speaks: stop, and the microphone")
sim.cmd({"at": 3400})
check(played()[-1] == (36, False) and count("voice.begin") == 2 and mic(), "one microphone, the person's")
stroke_up(3500)
# The finger that comes down in the breath between the clip and the microphone was meant for Chief's words too.
check(say(4000, 37, listen=True), "another")
sim.cmd({"at": 4320})
check(played()[-1] == (37, True) and not mic(), "spoken, the microphone not open yet")
sim.cmd({"at": 4330, "touch": [[1, 360, 330, 4330]]})
sim.cmd({"at": 4600})
check(not mic(), "a finger holds the microphone back")
sim.cmd({"at": 4650, "touch": [[0, 360, 330, 4650]]})
check(mic() and ops() == ["stop"], "its lift opens it: nothing was cut off")
stroke_up(4900)
check(say(5300, 38, listen=True), "and another")
sim.cmd({"at": 5800})
check(mic(), "the microphone opened by itself")
press(5850)
check(mic() and not count("voice.end") - 1, "a tap in that moment does not end a turn that has not begun")
sound(6000, 6400, 4000)
press(6600)
check(count("voice.end") == 2 and light() == "thinks", "a later one does")
sim.rx(6800, [dict(t="chief.end")])
# A touch while the bytes are still coming.
sim.rx(7000, [dict(t="chief.say", id=39, answer=False, listen=True)])
check(pcm(7010, 39, 0, 4096) == 4096, "half a clip")
press(7050)
check(mic() and pcm(7200, 39, 4096, 4096, last=True) == -1 and played()[-1] == (38, True) and ops() == ["stop"],
      "a touch before it is whole: the rest is refused, and nothing was cut off")
press(7500)
heard(7600)
sim.rx(7700, [dict(t="chief.say", id=40, answer=True, listen=False)])
check(pcm(7710, 40, 0, 4096) == 4096, "half an answer")
press(7750)
check(light() == "thinks" and pcm(7900, 40, 4096, 4096, last=True) == 8192, "a touch does not turn away an answer")
sim.cmd({"at": 8300})
check(played()[-1] == (40, True), "it is heard")
wordless("speaking first")
ends("speaking first")

# One more thing: Chief may add to its own words while the microphone they opened has heard nothing.
boot("more")
press(1000)
press(1300)
check(say(1500, 40, answer=True, listen=True), "an answer that ends in a question")
sim.cmd({"at": 2100})
check(mic() and count("voice.begin") == 2, "it listens")
wait(2200, 9000)
sim.rx(9000, [dict(t="chief.say", id=41, answer=False, listen=True)])
check(pcm(9010, 41, 0, 4096) == 4096 and mic(), "one more thing is on its way, the microphone still theirs")
check(pcm(9020, 41, 4096, 4096, last=True) == 8192, "it is whole")
sim.cmd({"at": 9150})
check(light() == "speaks" and not mic() and count("voice.abort") == 1 and count("voice.end") == 1, "the empty recording is dropped, and it is said")
sim.cmd({"at": 9800})
check(played()[-1] == (41, True) and mic() and count("voice.begin") == 3, "then it listens again")
wait(9900, 29200)
check(mic(), "for a silence of its own")
wait(29200, 30200)
check(not mic() and count("voice.abort") == 2, "twenty seconds")
check(say(30500, 42, listen=True), "Chief asks")
sim.cmd({"at": 31100})
sim.rx(31200, [dict(t="chief.say", id=43, answer=False, listen=True)])
check(pcm(31210, 43, 0, 4096) == 4096, "and begins to add to it")
sound(31300, 31700, 4000)
check(pcm(31710, 43, 4096, 4096, last=True) == -1 and mic() and count("voice.abort") == 2, "but the person speaks: the rest is refused, and they are not cut off")
check(not say(31800, 44, listen=True) and mic(), "nor is another taken")
sound(31900, 33100, 0)
check(count("voice.end") == 2 and light() == "thinks", "their words go to Chief whole")
sim.rx(33200, [dict(t="chief.end")])
press(33500)
check(mic() and not say(33700, 45, listen=True) and mic(), "a microphone the person opened is theirs from the start")
stroke_up(33900)
check(say(34300, 46, listen=True), "Chief asks")
sim.cmd({"at": 34900})
sim.rx(35000, [dict(t="chief.say", id=47, answer=False, listen=True)])
check(pcm(35010, 47, 0, 4096) == 4096, "adds")
press(35600)
check(pcm(35800, 47, 4096, 4096, last=True) == -1 and count("voice.end") == 3 and light() == "thinks", "and a tap ends the turn as ever")
sim.rx(35900, [dict(t="chief.end")])
wordless("one more thing")
ends("one more thing")

# Held: quiet. Chief never speaks first; what the person asks for is still answered.
boot("quiet")
hold_light(1000)
check(ops() == ["quiet"] and colour() == "silver" and not count("voice.begin"), "a hold sets Chief quiet, once, and its lift is no tap")
capture("06-quiet")
check(not say(2000, 50), "quiet: Chief does not speak first")
sim.rx(2100, [dict(t="chief.light", waiting=2)])
check(colour() == "silver" and small() == [8], "what waits shows on silver, and its small light")
press(2300)
check(mic() and ops() == ["quiet"], "a tap on silver talks")
sound(2500, 2900, 4000)
press(3000)
check(say(3200, 51, answer=True, listen=True), "the answer to it is spoken")
sim.cmd({"at": 3800})
check(mic(), "and the talk goes on")
hold_light(4000)
check(ops() == ["quiet", "voice"] and not mic() and count("voice.abort") == 1 and colour() == "amber",
      "a hold while it listens discards the words and gives the voice back")
hold_light(5000)
tap_small(6000, 1)
check(ops()[-2:] == ["quiet", "next"] and say(6200, 52), "a touch asks for words, quiet or not")
sim.cmd({"at": 6600})
check(played()[-1] == (52, True), "they are heard")
hold_light(6800)
press(7800)
sim.rx(8000, [dict(t="chief.say", id=53, answer=False, listen=True)])
check(pcm(8010, 53, 0, 4096) == 4096 and light() == "thinks", "an answer on its way")
hold_light(8100)
check(light() == "rests" and colour() == "silver" and pcm(9000, 53, 4096, 4096, last=True) == -1, "a hold while it thinks: quiet from that moment")
check(say(9100, 54) is False and played()[-1] == (52, True), "nothing more is said")
hold_light(9300)
check(say(10300, 55, ms=1000), "voice again")
sim.cmd({"at": 10500})
hold_light(10600)
check(ops()[-2:] == ["stop", "quiet"] and light() == "rests", "a hold on Chief's words stops them, then sets it quiet")
sim.cmd({"at": 11500})
check(played()[-1] == (55, False) and not mic(), "cut off")
# The computer keeps nothing of it over a new session, so the Pro says it again.
before = len(ops())
sim.rx(11600, FIXTURE[:1])
sim.rx(11700, [dict(t="chief.ready")])
check(ops()[before:] == ["quiet"] and colour() == "silver", "told again at chief.ready")
sim.cmd({"at": 12000, "host": False})
sim.cmd({"at": 12600, "host": True})
sim.rx(12700, FIXTURE[:1])
sim.rx(12800, READY)
sim.cmd({"at": 12900})
check(ops()[before:] == ["quiet", "quiet"] and colour() == "silver", "and after a replug")
wordless("quiet")
ends("quiet")

# An agent took the words: the light turns green and leaves by the top.
boot("sent", dict(t="chief.light", waiting=1))
press(1000)
sim.rx(1200, [dict(t="chief.sent")])
check(colour() == "green", "green, though it still thinks")
capture("07-sent")
top = min(r["y"] for r in sim.screen()["runs"] if r["w"] == 366)
sim.cmd({"at": 1900})
check(min(r["y"] for r in sim.screen()["runs"] if r["w"] == 366) < top - 200, "it leaves by the top")
sim.cmd({"at": 2150})
check(colour() == "amber" and light() == "thinks", "and the light is back, still thinking")
sim.rx(2300, [dict(t="chief.end"), dict(t="chief.light", waiting=0), dict(t="chief.sent")])
press(2400)
check(mic(), "a tap during the green talks")
sim.rx(2700, [dict(t="chief.sent")])
check(mic() and colour() == "blue", "never green over an open microphone")
wordless("sent")
ends("sent")

# What does not come, comes broken, or comes late leaves the light as it was, with no words.
boot("nothing")
press(1000)
sound(1200, 1700, 4000)
press(1800)
heard(2000)
wait(2100, 61900)
check(light() == "thinks", "a slow answer has a minute")
wait(61900, 62200)
check(light() == "rests", "then the light rests")
check(not say(62300, 60, answer=True), "and its answer comes too late")
press(62500)
press(62800)
sim.rx(63000, [dict(t="voice.error", uploadId=upload(), message="Quota")])
sim.cmd({"at": 63100})
check(light() == "rests", "a note the computer refused")
wordless("refused")
press(63300)
sim.rx(63500, [dict(t="voice.error", uploadId=upload(), message="Sign in on your computer")])
sim.cmd({"at": 63600})
check(not mic() and light() == "rests" and not [m for m in sent("voice.end") if m["uploadId"] == upload()],
      "refused with the microphone still open: it closes")
wordless("refused at once")
press(63800)
press(64100)
lost = upload()
check(say(64300, 61, answer=True, listen=True), "an answer proves the words arrived, though their own receipt was lost")
sim.cmd({"at": 64900})
check(mic(), "and the talk goes on")
sim.rx(65000, [dict(t="voice.transcript", uploadId=lost, text="")])
check(mic() and count("voice.begin") == 5, "the receipt of the last note is not this one's")
press(65600)
heard(65700)
sim.cmd({"at": 65800, "speaker": False})
check(say(65900, 62, answer=True, listen=True), "the bytes are held")
sim.cmd({"at": 66100})
check(played()[-1] == (62, False) and light() == "rests" and not mic(), "a speaker that does not start: not played, no microphone")
sim.cmd({"at": 66200, "speaker": True})
check(say(66300, 63, listen=True, ms=1000), "a clip")
sim.cmd({"at": 66500, "speaker": False})
sim.cmd({"at": 66700})
check(played()[-1] == (63, False) and light() == "rests" and not mic(), "a speaker that stops midway")
sim.cmd({"at": 66800, "speaker": True})
wordless("failed")
ends("nothing")

# A room noise ended the turn: the microphone goes on for the rest of the same twenty seconds.
boot("noise")
check(say(1000, 70, listen=True), "Chief asks")
sim.cmd({"at": 1500})
check(mic(), "the microphone opens")
wait(1600, 9000)
sound(9000, 9300, 3000)
sound(9300, 10500, 0)
check(light() == "thinks" and count("voice.end") == 1, "a door shuts")
heard(10600)
sim.rx(10700, [dict(t="chief.end", missed=True)])
sim.cmd({"at": 10800})
check(mic() and count("voice.begin") == 2, "nothing was made out: it listens on")
wait(11000, 21300)
check(mic(), "until")
wait(21300, 21900)
check(not mic() and light() == "rests", "twenty seconds from when it first opened")
press(22000)
sound(22200, 22600, 3000)
press(22700)
sim.rx(22900, [dict(t="chief.end", missed=True)])
sim.cmd({"at": 23100})
check(not mic() and light() == "rests", "a microphone the person opened stays shut")
check(say(23300, 71, listen=True), "Chief asks again")
sim.cmd({"at": 23800})
sound(23900, 24400, 4000)
sound(24400, 25600, 0)
sim.rx(25700, [dict(t="chief.end")])
sim.cmd({"at": 26000})
check(not mic() and light() == "rests", "understood, and nothing to say: it does not listen on")
wordless("noise")
ends("noise")

# The bytes of a clip: every frame is answered with what is held, which is where the next one starts.
boot("bytes")
sim.rx(900, [dict(t="chief.say", id=80, answer=False, listen=False)])
check(pcm(1000, 81, 0, 320) == -1, "another clip's bytes")
check(pcm(1010, 80, 0, 4096) == 4096, "the first frame")
check(pcm(1020, 80, 0, 4096) == 4096, "sent twice")
check(pcm(1030, 80, 8192, 4096, last=True) == 4096, "one was lost: go on from there")
sim.rx(1035, [dict(t="chief.say", id=80, answer=False, listen=False)])
check(pcm(1040, 80, 4096, 4096) == 8192, "a chief.say told twice keeps what is held")
check(pcm(1060, 80, 8192, 4096, last=True) == 12288, "the last frame")
check(pcm(1070, 80, 8192, 4096, last=True) == 12288, "sent twice while it plays")
sim.cmd({"at": 1600})
check(played() == [(80, True)] and pcm(1700, 80, 8192, 4096, last=True) == 12288, "and after it")
sim.cmd({"at": 1900})
check(played() == [(80, True)], "told once")
sim.rx(1950, [dict(t="chief.say", id=80, answer=False, listen=False)])
check(pcm(1960, 80, 0, 640, last=True) == 12288, "a clip that is over is not begun again")
sim.rx(2000, [dict(t="chief.gone"), *READY, dict(t="chief.say", id=80, answer=False, listen=False)])
check(pcm(2010, 80, 0, 640, last=True) == 640, "a Chief that started again counts its clips again")
sim.cmd({"at": 2300})
check(played() == [(80, True)] * 2, "and is heard")
for what, args in (("no id", (0, 0, 320, 320)), ("an odd length", (83, 0, 0, 321)), ("an odd offset", (83, 1, 0, 320)), ("an odd total", (83, 0, 321, 321)),
                   ("a total that is not its end", (83, 0, 640, 320)), ("one before it", (83, 640, 320, 320)), ("more than 16 s", (83, 512000, 0, 2)),
                   ("far more", (83, 4294967294, 0, 2)), ("nothing, and no total", (83, 0, 0, 0))):
    sim.rx(2400, [dict(t="chief.say", id=83, answer=False, listen=False)])
    check(raw_pcm(2410, *args) == -1, "refused: " + what)
for bad in (dict(id=0), dict(id=-4), dict(id="84"), dict(), dict(id=1.5)):
    sim.rx(2500, [dict(t="chief.say", answer=False, listen=False, **bad)])
check(say(2600, 84, ms=16000), "16 s, the longest")
wait(2700, 18000)
check(light() == "speaks", "are heard")
wait(18000, 18800)
check(played()[-1] == (84, True), "to their end")
sim.rx(19000, [dict(t="settings.set", muted=False), dict(t="agents.begin"), RING[0], dict(t="agents.end", total=1), dict(t="turn.started", agentId=RING[0]["id"]),
               dict(t="turn.error", agentId=RING[0]["id"], message="Tests failed")])
check(say(19100, 85, ms=400), "a clip whose last byte lands in a chime")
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
sim.rx(2100, [dict(t="chief.say", id=90, answer=True, listen=False)])
check(add(2110, 90, 0, 240, last=False), "the first of it")
sim.cmd({"at": 2150})
check(light() == "thinks", "too little in hand to begin")
check(add(2200, 90, 7680, 10, last=False), "a quarter of a second")
sim.cmd({"at": 2230})
check(light() == "speaks" and not played(), "it speaks, its length not known")
check(add(2400, 90, 8000, 1000, last=False), "more comes as it speaks")
wait(2400, 3300)
check(light() == "speaks" and count("voice.begin") == 1, "without a stop")
sim.rx(3310, [dict(t="chief.say", id=90, answer=True, listen=True)])
check(pcm(3320, 90, 40000, 0, last=True) == 40000 and pcm(3330, 90, 40000, 0, last=True) == 40000, "that was all, said with no sound, and once more")
check(light() == "speaks" and not played(), "what is in hand is still spoken")
sim.cmd({"at": 3620})
check(played() == [(90, True)], "to its end, once")
sim.cmd({"at": 3800})
check(mic() and count("voice.begin") == 2, "and the microphone opens, as its last sentence asked")
stroke_up(4000)
check(say(5000, 91, ms=100), "a clip shorter than that")
sim.cmd({"at": 5050})
check(light() == "speaks", "begins with its last frame")
sim.cmd({"at": 5200})
check(played()[-1] == (91, True), "and is heard")
wordless("in pieces")
ends("in pieces")

# The next sentence is late: Chief still speaks, for the light and for a touch. After three seconds the clip is over.
boot("dry")
sim.rx(1000, [dict(t="chief.say", id=92, answer=False, listen=True)])
check(add(1010, 92, 0, 300, last=False), "one sentence")
wait(1100, 3900)
check(light() == "speaks" and not mic() and not played(), "nothing more comes: it still speaks")
check(add(3900, 92, 9600, 300, last=False), "the next comes in time")
wait(3950, 7100)
check(light() == "speaks" and not played(), "it goes on, and waits again")
wait(7100, 7400)
check(light() == "rests" and played() == [(92, False)] and not mic(), "three seconds: over, not heard to its end, and no microphone")
check(pcm(7500, 92, 19200, 640) == -1 and pcm(7510, 92, 19200, 0, last=True) == -1, "what still comes of it is refused")
sim.rx(7600, [dict(t="chief.say", id=92, answer=False, listen=False)])
check(pcm(7610, 92, 19200, 640) == -1 and light() == "rests", "also when it is announced again")
sim.rx(8000, [dict(t="chief.say", id=93, answer=False, listen=True)])
check(add(8010, 93, 0, 300, last=False), "another")
wait(8100, 9000)
press(9000)
check(ops() == ["stop"] and mic() and pcm(9200, 93, 9600, 640) == -1, "a touch while it is dry cuts it off: the rest is refused, and the microphone is theirs")
sim.cmd({"at": 9300})
check(played()[-1] == (93, False), "and told so")
stroke_up(9500)
sim.rx(10000, [dict(t="chief.say", id=94, answer=False, listen=False)])
check(add(10010, 94, 0, 300, last=False) and add(10100, 94, 9600, 1000, last=False), "a long one")
hold_light(10500)
check(ops()[-2:] == ["stop", "quiet"] and light() == "rests" and pcm(11200, 94, 41600, 640) == -1, "a hold in the middle of it: quiet, and the rest is refused")
hold_light(11500)
sim.rx(12600, [dict(t="chief.say", id=95, answer=False, listen=False)])
check(add(12610, 95, 0, 100, last=False), "a tenth of a second, and then nothing")
wait(12700, 15500)
check(played()[-1] == (94, False), "is waited for")
wait(15500, 15900)
check(played()[-1] == (95, False) and light() == "rests", "three seconds")
press(16000)
sound(16200, 16700, 4000)
press(16800)
heard(17000)
sim.rx(17100, [dict(t="chief.say", id=96, answer=True, listen=False)])
check(add(17110, 96, 0, 100, last=False) and light() == "thinks", "an answer that never comes")
wait(17200, 20400)
check(played()[-1] == (96, False) and light() == "rests", "is not waited for either")
wordless("dry")
ends("dry")

# One more thing, in pieces, while the microphone Chief's words opened has heard nothing.
boot("more-in-pieces")
check(say(1000, 97, listen=True), "Chief asks")
sim.cmd({"at": 1600})
check(mic(), "it listens")
sim.rx(3000, [dict(t="chief.say", id=98, answer=False, listen=False)])
check(add(3010, 98, 0, 200, last=False) and mic(), "the first of it comes, the microphone still theirs")
check(add(3100, 98, 6400, 200, last=False), "enough to begin")
sim.cmd({"at": 3250})
check(light() == "speaks" and not mic() and count("voice.abort") == 1, "the empty recording is dropped, and it is said")
sim.rx(3300, [dict(t="chief.say", id=98, answer=False, listen=True)])
check(pcm(3310, 98, 12800, 3200, last=True) == 16000, "its last")
sim.cmd({"at": 4000})
check(played()[-1] == (98, True) and mic() and count("voice.begin") == 2, "then it listens again")
wordless("more in pieces")
ends("more in pieces")

# What belongs to a session ends with it: a clip, a recording, a think, and what waited.
for change in ("another computer", "a replug", "a restart"):
    for state in ("recording", "thinking", "speaking"):
        boot(f"session-{change}-{state}".replace(" ", "-"), dict(t="chief.light", waiting=0 if state != "speaking" else 2))
        case = f"{change} while {state}: "
        if state == "speaking":
            check(say(1000, 90, listen=True, ms=1500), case + "a clip")
        else:
            press(1000)
        if state == "thinking":
            press(1300)
        sim.rx(1500, FIXTURE[:1])   # a keepalive on the same link keeps it all
        sim.cmd({"at": 1600})
        check(light() == {"recording": "listens", "thinking": "thinks", "speaking": "speaks"}[state], case + "a keepalive changes nothing")
        voices = [m["t"] for m in sim.sent if m["t"].startswith("voice.")]
        if change == "another computer":
            sim.rx(1800, [dict(FIXTURE[0], machine=dict(id="another", name="Other"))])
        elif change == "a replug":
            sim.cmd({"at": 1800, "host": False})
            sim.cmd({"at": 2400, "host": True})
            sim.rx(2500, FIXTURE[:1])
        else:   # a frame with no number on a numbered link: the daemon restarted
            sim.cmd({"at": 1800, "rx": base64.b64encode(frame(dict(t="ping"))).decode()})
            sim.rx(2500, FIXTURE[:1])
        sim.rx(2600, READY)
        sim.cmd({"at": 3200})
        check(light() == "rests" and not mic() and colour() == "blue" and not small(), case + "the new session starts from nothing")
        check(not played() and [m["t"] for m in sim.sent if m["t"].startswith("voice.")] == voices, case + "and hears nothing of the old one")
        check(say(3300, 90), case + "a clip of the new one, under the same number")
        sim.cmd({"at": 3700})
        check(played() == [(90, True)], case + "is heard")
        press(3900)
        check(mic() and sent("voice.begin")[-1]["agentId"] == "@chief", case + "and the next tap talks")
        ends(case)

# The computer locks: the glass goes dark, Chief is silent, and what waits still waits at the unlock.
boot("lock", dict(t="chief.light", waiting=3))
check(say(1000, 100, listen=True, ms=1500), "a clip")
sim.rx(1300, [dict(t="sleep")])
sim.cmd({"at": 1500})
check(played() == [(100, False)] and light() == "rests", "a lock cuts Chief off")
check(not say(1600, 101), "and nothing is said to an empty chair")
sim.rx(1700, [dict(t="chief.light", waiting=4)])
check(ops() == [], "a lock is no touch")
press(2000)
sim.cmd({"at": 2200})
check(ops() == ["wakeDisplay"] and texts(sim.screen()) == ["Waiting for Mac"] and not sim.hit("chief"), "a touch on the dark glass wakes the Mac, and only that")
press(2600)
check(ops() == ["wakeDisplay"] and not count("voice.begin"), "a second one while it waits is nothing")
wait(3000, 7000)
press(7300)
check(ops() == ["wakeDisplay"] * 2, "after five seconds it asks again")
sim.rx(7800, [dict(t="wake")])
sim.cmd({"at": 8000})
check(colour() == "amber" and len(small()) == 3 and light() == "rests", "the unlock shows what came meanwhile")
press(8200)
check(ops()[-1] == "next", "and a tap asks for it")
sim.rx(8400, [dict(t="chief.end"), dict(t="chief.light", waiting=0)])
press(8600)
check(mic(), "a talk")
sim.rx(8900, [dict(t="sleep")])
sim.cmd({"at": 9100})
check(not mic() and [m["uploadId"] for m in sent("voice.abort")] == [upload()], "a lock discards words still being said")
sim.rx(9500, [dict(t="wake")])
press(9800)
sound(10000, 10400, 4000)
press(10500)
sim.rx(10600, [dict(t="sleep")])
sim.cmd({"at": 10700})
check(count("voice.end") == 1 and count("voice.abort") == 1, "but not words the person finished")
heard(10900)
check(not say(11000, 102, answer=True), "whose answer waits for the unlock")
# A finger that is down through the unlock is no tap on what appears under it.
sim.cmd({"at": 16500, "touch": [[1, 360, 290, 16500]]})
sim.rx(16600, [dict(t="wake")])
sim.cmd({"at": 16800, "touch": [[0, 360, 290, 16800]]})
check(not mic() and light() == "rests", "the touch that wakes the Mac does nothing else")
ends("lock")

# Nobody is there: no computer, or one without Chief. The light is dim and still, and a touch on it is told no.
def shakes(t, what):   # the light turns left and right, and is back in its place
    ring = lambda: next(r["x"] for r in sim.screen()["runs"] if r["w"] == 366)
    seen = []
    for at in range(t, t + 420, 30):
        sim.cmd({"at": at})
        seen.append(ring())
    sim.cmd({"at": t + 500})
    check(min(seen) < 170 and max(seen) > 188 and ring() == 177, what + f": the light says no {seen}")


sim = Sim("nobody")
sim.cmd({"at": 0, "host": True})
sim.cmd({"at": 0})
def off(what): check(page() == "off" and colour() == "off" and not sim.screen()["hits"] and light() == "rests", what); wordless(what)
off("a cold start is a light that is off")
capture("08-off")
still = pixels()
sim.cmd({"at": 200})
check(pixels() == still, "it does not breathe")
press(210)
shakes(300, "a tap with no computer")
slide(900, True)
shakes(1110, "a swipe to a Live that has nobody")
sim.rx(1700, [*FIXTURE, dict(t="needs", total=0, items=[]), dict(t="chief.sent"), dict(t="chief.say", id=1, answer=False, listen=True)])
sim.cmd({"at": 1800})
off("a computer without Chief")
check(pcm(1810, 1, 0, 640, last=True) == -1, "a clip before chief.ready is not taken")
for i, touch in enumerate((lambda t: press(t), lambda t: hold_light(t - 670), lambda t: stroke_up(t - 110), lambda t: slide(t - 110, False))):
    touch(2700 + 1500 * i)
    shakes(2790 + 1500 * i + 30, ("a tap", "a hold", "a stroke up", "a swipe right")[i])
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
check(count("voice.end") == 1 and "Sending" in texts(sim.screen()), "a second sends it")
sim.rx(10700, [dict(t="voice.transcript", agentId=one, uploadId=upload(), text="run the tests"), dict(t="turn.started", agentId=one)])
sim.cmd({"at": 10800})
check("Sent" in texts(sim.screen()), "the tile says so")
sim.cmd({"at": 13000})
sim.rx(13100, [dict(t="turn.done", agentId=one), dict(t="summary", agentId=one, text="done", recap="All 41 tests pass.", tier="list")])
sim.cmd({"at": 13200})
check("Done" in texts(sim.screen()), "then its answer is there")
def look(t, h):
    x, y = h["x"] + 60, h["y"] + 60
    sim.cmd({"at": t + 650, "touch": [[1, x, y, t], [0, x, y, t + 650]]})
    sim.cmd({"at": t + 700})
look(13300, sim.hit("follow", one))
check(page() == "agent" and "All 41 tests pass." in " ".join(texts(sim.screen())), "to read in a closer look")
slide(14300, False)
sim.rx(14600, [dict(t="needs", total=1, items=[dict(id="q1", agentId=two, ageS=5, kind="card", act="v", text="Ship the beta tonight?", take=True)])])
sim.cmd({"at": 14700})
sim.tap(14800, sim.hit("need", "q1"))
sim.cmd({"at": 14950})
check(page() == "agent" and "Ship the beta tonight?" in " ".join(texts(sim.screen())), "a waiting tile shows its question, with no Chief to tell it")
capture("10-question-without-chief")
slide(15100, False)
slide(15500, False)
off("and a swipe right is back at the light")
check(not ops(), "with not one word to Chief")
# Chief comes, goes, and comes back, in one session.
sim.rx(16000, READY)
sim.cmd({"at": 16100})
check(page() == "chief" and colour() == "blue" and sim.hit("chief"), "chief.ready lights it")
for i, state in enumerate(("resting", "listening", "thinking", "speaking")):
    t = 17000 + 3000 * i
    sim.rx(t - 100, [dict(t="chief.light", waiting=2 if state == "resting" else 0)])
    if state in ("listening", "thinking"):
        press(t)
    if state == "thinking":
        press(t + 200)
    if state == "speaking":
        check(say(t, 200, listen=True, ms=1000), "a clip")
    ends_with = count("voice.abort")
    sim.rx(t + 400, [dict(t="chief.gone")])
    sim.cmd({"at": t + 700})
    off("Chief ended while " + state)
    check(not mic() and count("voice.abort") == ends_with + (state in ("listening", "thinking")), "and the words to it are discarded")
    press(t + 800)
    shakes(t + 920, "then a tap")
    check(not say(t + 1500, 210 + i), "and no clip is taken")
    sim.rx(t + 1700, READY)
    sim.cmd({"at": t + 1800})
    check(page() == "chief" and colour() == "blue" and light() == "rests" and not small(), "back: lit, and at rest")
check(played() == [(200, False)], "the clip did not reach its end")
slide(29000, True)
sim.tap(29300, sim.hit("follow", one))
sim.rx(29600, [dict(t="chief.gone")])
sim.cmd({"at": 29900})
check(mic() and page() == "live", "a note to an agent goes on without Chief")
sim.tap(30000, sim.hit("follow", one))
sim.rx(30300, [dict(t="voice.transcript", agentId=one, uploadId=upload(), text="go on")])
sim.cmd({"at": 30400})
check("Sent" in texts(sim.screen()), "and arrives")
sim.rx(30500, READY)
sim.cmd({"at": 30600})
check(page() == "live", "Chief's return does not take the glass")
# A gap in the cable, shorter than the screen's hold.
sim.cmd({"at": 33000, "host": False})
sim.cmd({"at": 33500})
off("an unplugged Pro")
slide(33600, True)
sim.tap(33900, sim.hit("follow", one))
sim.cmd({"at": 34100})
check(page() == "live" and not mic() and "Not connected" in texts(sim.screen()), "Live still shows who is there, and says why a tile does not talk")
sim.cmd({"at": 34200, "host": True})
sim.rx(34300, FIXTURE[:1])
sim.rx(34400, READY)
sim.cmd({"at": 34500})
sim.tap(34600, sim.hit("follow", one))
check(mic(), "and it does again once the computer is back")
ends("nobody")

# ---- Live: every agent, by touch, and what the computer really receives ------------------------------------------
ids = [f"w{i}" for i in range(10)]
agents = [dict(RING[0], id=key, name=f"Checkout migration {i:02d}", host="harness", engine="claude" if i % 2 else "codex")
          for i, key in enumerate(ids)]
tab = dict(FIXTURE[1]["items"][0], agents=len(ids), agentIds=ids, panes=len(ids))


def need(ident, agent, text, take=True):
    return dict(id=ident, agentId=agent, ageS=12, kind="card" if take else "pane", act="v" if take else "", text=text, take=take)


def keys():   # the tiles that talk, in the order they are drawn
    return [h["id"] for h in sim.screen()["hits"] if h["action"] == "follow"]


def tiles():
    return [tuple(h[k] for k in ("x", "y", "w", "h")) for h in sim.screen()["hits"] if h["action"] == "follow"]


def ring(size):   # the green ring of an open microphone, by the size it has in a 3 x 3, 2 x 2 or 1 x 1 grid
    return any(r["w"] == size and r["h"] == size for r in sim.screen()["runs"])


def crop(h, w=216, height=144):
    path = os.path.join(out, "tile.png")
    sim.cmd({"png": path})
    with Image.open(path) as pic:
        data = pic.convert("RGB").crop((h["x"], h["y"], h["x"] + w, h["y"] + height)).tobytes()
    return [data[i:i + 3] for i in range(0, len(data), 3)]


def scroll(t, start, end):   # one stroke in the grid
    sim.cmd({"at": t + 160, "touch": [[1, 330, start, t], [1, 330, (start + end) // 2, t + 80], [1, 330, end, t + 140],
                                      [0, 330, end, t + 160]]})
    sim.cmd({"at": t + 240})


def home(what): check(page() == "chief" and light() == "rests" and not mic(), what)


# One visit, two notes. Incoming work and a new order cannot move the tile under the finger.
boot("notes", dict(t="agents.begin"), *agents, dict(t="agents.end", total=len(ids), tab="desk-1"),
     *[dict(t="turn.started", agentId=k) for k in ids[:-1]], dict(t="chief.keys", ids=["w9", "w4", "w8"]))
sim.rx(830, [dict(t="sleep")])
sim.rx(860, [dict(t="wake")])
slide(900, True)
order = keys()
check(page() == "live" and len(order) == 9 and order[:3] == ["w9", "w4", "w8"], "the agents talked to last come first, also after a sleep")
check(all(h["action"] in ("follow", "layout") for h in sim.screen()["hits"]), "Live is its agents, with no button to page or go back")
check(sum(r["kind"] in (3, 16) for r in sim.screen()["runs"]) >= 9, "each tile has its engine's pet")
capture("20-live")
for i, key in enumerate(["w9", "w4"]):
    base = 1300 + 2600 * i
    h = sim.hit("follow", key)
    sim.tap(base, h)
    sim.cmd({"at": base + 200})
    check(sent("voice.begin")[-1]["agentId"] == key and keys() == order and ring(156), "a tap opens the microphone for that agent, in place")
    before = crop(h)
    check(sum(g > r + 45 and g > b + 10 and g > 95 for r, g, b in before) > 350, "the tile is a green ring")
    check("migration 03" in texts(sim.screen()) and not {"Cancel", "Listening", "×", "↑"} & set(texts(sim.screen())), "its name stays, with no button")
    capture("21-note")
    sound(base + 210, base + 900, 2700)
    check(sum(a != b for a, b in zip(before, crop(h))) > 800, "the ring moves with the voice")
    sound(base + 900, base + 2120, 0)
    check(count("voice.end") == i and ring(156), "a pause never sends a note")
    sim.tap(base + 2130, h)
    sim.cmd({"at": base + 2300})
    check(count("voice.end") == i + 1 and "Sending" in texts(sim.screen()), "the second tap sends it, once")
    result, started = dict(t="voice.transcript", agentId=key, uploadId=upload()), dict(t="turn.started", agentId=key)
    sim.rx(base + 2340, [dict(t="chief.keys", ids=["w4", "w9"]), *([started, result] if i else [result, started])])
    sim.cmd({"at": base + 2440})
    check(keys() == order and "Sent" in texts(sim.screen()), "the tile says Sent, and nothing moves meanwhile")
check([m["agentId"] for m in sent("voice.begin")] == ["w9", "w4"] and not count("agent.open") and not ops(), "two notes, and no detour")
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
sim.tap(7800, sim.hit("follow", "w4"))
sim.cmd({"at": 8050})
sim.tap(8060, sim.hit("follow", "w9"))
check(count("voice.end") == 2 and mic(), "a tap on another agent neither sends a note nor turns it")
stroke_up(8200, start=694)
check(count("voice.abort") == 1 and not mic(), "a stroke up discards it")
sim.tap(8700, sim.hit("follow", "w4"))
h = sim.hit("follow", "w4")
sim.cmd({"at": 9280, "touch": [[1, h["x"] + 70, h["y"] + 155, 9040], [1, h["x"] + 70, h["y"] + 85, 9140],
                              [1, h["x"] + 70, h["y"] + 19, 9240], [0, h["x"] + 70, h["y"] + 19, 9280]]})
check(count("voice.abort") == 2, "also one that starts on the tile")
sim.rx(9400, [dict(t="chief.sent")])
check(say(9450, 300, listen=True, ms=600), "Chief is heard on Live too")
sim.cmd({"at": 9700})
check(page() == "live" and light() == "speaks", "with Live still on the glass")
sim.cmd({"at": 10500})
check(page() == "listen" and mic() and sent("voice.begin")[-1]["agentId"] == "@chief", "the microphone opens on the light")
stroke_up(10600)
slide(11000, True)
check(say(11300, 301, listen=True, ms=900), "again")
sim.cmd({"at": 11500})
h = sim.hit("follow", "w4")
sim.cmd({"at": 12180, "touch": [[1, h["x"] + 50, h["y"] + 50, 11520], [0, h["x"] + 50, h["y"] + 50, 12180]]})
check(ops() == ["stop"] and page() == "agent" and sim.screen()["stack"][-1]["agent"] == "w4", "a finger on Live cuts it off, and does what it came for")
wait(12200, 13500)
check(not mic() and played()[-1] == (301, False), "no microphone after it")
check(not {"Live", "Working"} & set(texts(sim.screen())), "the closer look has no clock")
stroke_up(13600, start=694)
check(page() == "live", "a stroke up from the bottom goes back")
# A think goes on under Live: the person looks at their agents while Chief thinks.
slide(13900, False)
press(14300)
sound(14500, 14900, 4000)
press(15000)
heard(15100)
slide(15200, True)
check(page() == "live" and say(15600, 302, answer=True, listen=True), "the answer finds them on Live")
sim.cmd({"at": 16300})
check(page() == "listen" and mic(), "and the talk goes on, on the light")
press(16900)
heard(17000)
slide(17100, True)
sim.tap(17500, sim.hit("follow", "w9"))
check(mic() and sent("voice.begin")[-1]["agentId"] == "w9", "or they turn to an agent instead")
check(not say(17700, 303, answer=True) and mic(), "over whose note no answer is said")
stroke_up(17900, start=694)
# A question on a tile.
rows = [need("u", "w2", "Continuing", take=False), need("a", "w3", "Which target?"), need("b", "w4", "Which version?")]
sim.rx(18300, [dict(t="needs", total=len(rows), items=rows)])
sim.cmd({"at": 18500})
capture("22-questions")
check(texts(sim.screen()).count("?") >= 2 and not {"Which target?", "Which version?"} & set(texts(sim.screen())), "a waiting tile has a ?, not its words")
check([h["action"] for h in sim.screen()["hits"] if h["action"] in ("need", "follow")][:2] == ["need", "need"], "and comes first")
sim.tap(18600, sim.hit("need", "b"))
last = sent("chief.control")[-1]
check(page() == "chief" and light() == "thinks" and last == dict(t="chief.control", op="next", id=0, agentId="w4"), f"a tap asks Chief about that agent: {last}")
check(say(18900, 304, listen=True), "Chief tells it")
sim.cmd({"at": 19500})
check(mic(), "and listens for the answer")
slide(19700, True)
check(page() == "live" and not mic() and count("voice.end") == 4, "a swipe leaves it, and discards the turn")
check([m["agentId"] for m in sent("agent.open")] == ["w4"], "only the closer look moved the computer's screen")
check(not hushes(), "a note to an agent waits for its second tap, pauses or not")
ends("notes")

# A sideways swipe is the way to Live also from an open microphone; the other side of the light is empty.
for left in (True, False):
    boot(f"leave-{left}", *FIXTURE[RING_AT:])
    check(say(1000, 310, listen=True), "Chief asks")
    sim.cmd({"at": 1600})
    check(mic(), "and listens")
    slide(1800, left)
    check((page(), mic(), count("voice.abort")) == (("live", False, 1) if left else ("listen", True, 0)),
          "a swipe left leaves and discards" if left else "a swipe right is nothing")
    if left:
        slide(2300, False)
        sim.cmd({"at": 3000})
        home("back at the light, the discarded turn stays closed")
    check(not count("voice.end"), "nothing was sent")
    ends("leaving")

# The grid follows the finger, settles on whole rows, and keeps its place; the names above it slide on their own.
many = [dict(agents[i % 2], id=f"a{i}", name=f"Worker {i:02d}") for i in range(24)]
TEAMS = ["Payments", "Search", "Accounts", "Infrastructure", "Mobile", "Devices", "Catalog", "Billing"]
teams = [dict(FIXTURE[1]["items"][0], id=f"desk-{k + 1}", name=name, agents=3, agentIds=[a["id"] for a in many[k * 3:k * 3 + 3]], panes=3)
         for k, name in enumerate(TEAMS)]
roster = [dict(t="agents.begin"), *many, dict(t="agents.end", total=len(many), tab="desk-1")]
boot("grid", *roster, dict(t="chief.keys", ids=[a["id"] for a in many[:9]]))
slide(900, True)
first = keys()
check(len(first) == 9, "nine tiles")
sim.cmd({"at": 1360, "touch": [[1, 330, 550, 1280], [1, 330, 440, 1360]]})
capture("23-scrolling")
sim.cmd({"at": 1500, "touch": [[1, 330, 108, 1470], [0, 330, 108, 1500]]})
sim.cmd({"at": 1680})
check(len(keys()) == 9 and keys()[:3] == first[6:], "two rows on, the last one stays for context")
scroll(1800, 110, 570)
check(keys() == first, "and back")
scroll(2200, 560, 100)
scroll(2600, 560, 100)
check(len(keys()) == 9 and not set(first) & set(keys()), "past the first nine")
place = keys()
sim.rx(2930, [dict(FIXTURE[1], items=teams)])
sim.cmd({"at": 3000})
layout, grid = sim.hit("layout"), tiles()
sim.rx(3100, [dict(FIXTURE[1], selected="", items=[])])
sim.cmd({"at": 3150})
check(sim.hit("open_tab", "desk-1") and keys() == place, "a window that hands over does not take the teams away")
sim.rx(3160, [dict(FIXTURE[1], items=teams)])
sim.cmd({"at": 3190})
check(sim.hit("open_tab", "desk-1") and not sim.hit("open_tab", "desk-8"), "the names start at the first team")
sim.cmd({"at": 3360, "touch": [[1, 630, 45, 3200], [1, 365, 45, 3280], [1, 120, 45, 3340], [0, 120, 45, 3360]]})
sim.cmd({"at": 3440})
capture("24-teams")
check(sim.hit("layout") == layout and all(h["x"] >= 84 for h in sim.screen()["hits"] if h["action"] == "open_tab"), "they slide under the grid's own button")
check(not sim.hit("open_tab", "desk-1") and sim.hit("open_tab", "desk-6") and keys() == place, "later teams come, the grid stays")
sim.tap(3650, sim.hit("open_tab", "desk-6"))
sim.cmd({"at": 3820})
check(set(keys()) == {"a15", "a16", "a17"} and tiles() == grid[:3], "a tap shows that team, at the same size")
sim.cmd({"at": 4000, "touch": [[1, 100, 45, 3850], [1, 390, 45, 3910], [1, 660, 45, 3970], [0, 660, 45, 4000]]})
press(4060, 131, 45)
sim.cmd({"at": 4200})
check(keys() == place, "All is back where it was")
sim.tap(4300, sim.hit("open_tab", "desk-1"))
sim.cmd({"at": 4510})
slide(4700, False)
home("a swipe right from a team is the light too")
slide(5100, True)
check(keys() == ["a0", "a1", "a2"] and sim.hit("open_tab", "desk-1"), "the team is still chosen at the next visit")
sim.rx(5300, [dict(t="chief.keys", ids=[a["id"] for a in reversed(many)])])
sim.cmd({"at": 5400})
check(keys() == ["a2", "a1", "a0"], "a team has the same order as All")
sim.rx(5500, [dict(t="needs", total=1, items=[need("pay", "a0", "Ship checkout?")])])
sim.cmd({"at": 5600})
check(sim.hit("need", "pay")["x"] == 24, "a question comes first inside a team")
sim.rx(5700, [dict(t="needs", total=0, items=[])])
sim.cmd({"at": 5800})
check(keys() == ["a2", "a1", "a0"], "and gives its place back")
ends("the grid")

# Three sizes, for every team alike. A note waits for its second tap, however long.
boot("sizes", *roster, dict(FIXTURE[1], items=teams), dict(t="chief.keys", ids=[a["id"] for a in many[:9]]))
slide(900, True)


def resize(t, n):
    h = sim.hit("layout")
    check(h and h["x"] < sim.hit("open_tab")["x"], "the grid's button is before All")
    sim.tap(t, h)
    sim.cmd({"at": t + 185})
    check(len(set(keys())) == len(keys()) == n * n, f"{n} by {n}")


resize(1300, 2)
two = tiles()
press(1600, 235, 44)
sim.cmd({"at": 1750})
check(tiles() == two[:3], "a team has two columns too")
press(1830, 130, 44)
sim.cmd({"at": 1980})
check(tiles() == two, "and All again")
at_top = keys()[0]
resize(2190, 1)
capture("25-one")
check(keys()[0] == at_top, "the same agent stays in view")
scroll(2380, 550, 180)
sim.cmd({"at": 2750})
check(keys() == ["a1"], "one by one, one agent a stroke")
resize(2910, 3)
check("a1" in keys(), "it is still there in the full grid")
resize(3210, 2)
h = sim.hit("follow", keys()[0])
sim.tap(3510, h)
wait(3700, 24900)
check(mic() and ring(216), "a note stays open through any silence")
sound(25000, 25500, 2700)
sound(25500, 27800, 0)
check(mic() and not count("voice.end") and not count("voice.abort"), "and through any pause")
sim.tap(27900, h)
check(count("voice.end") == 1, "until its second tap")
ends("the sizes")

# The other apps are filters beside the teams; the computer sends the list of the one that is chosen.
apps = dict(FIXTURE[2], apps=[dict(FIXTURE[2]["apps"][0], name="ChatGPT"), FIXTURE[2]["apps"][1]])
boot("apps", apps, *FIXTURE[RING_AT:])
slide(900, True)
check(sim.hit("pick_app", "codex") and len(keys()) == 2, "ChatGPT is beside the app in front")
sim.tap(1300, sim.hit("pick_app", "codex"))
sim.cmd({"at": 1450})
check([m["app"] for m in sent("app.pick")] == ["codex"], "choosing it asks for its agents, once")
check(sim.hit("pick_app", "codex") and not keys(), "and shows none of the others' meanwhile")
sim.rx(1520, [dict(apps, shown="codex")])
sim.rx(1690, [dict(t="agents.begin"), dict(RING[0], id="thread", name="Launch notes", host="codex", engine="codex"),
              dict(t="agents.end", total=1, tab="", view="machine")])
sim.cmd({"at": 1900})
check(keys() == ["thread"] and len(sim.screen()["stack"]) == 1 and tiles() == [(24, 84, 216, 198)], "they are tiles like any other")
press(2050, 131, 41)
sim.cmd({"at": 2200})
check(keys() == ["thread"] and sim.hit("pick_app", "codex"), "All clears the filter")
sim.tap(2330, sim.hit("pick_app", "codex"))
sim.cmd({"at": 2480})
check(keys() == ["thread"] and count("app.pick") == 1, "choosing what is there asks for nothing")
sim.rx(2580, [apps, *FIXTURE[RING_AT:]])
sim.cmd({"at": 2780})
check(len(keys()) == 2, "when the computer shows another app, the filter goes")
slide(2910, False)
home("and a swipe right is the light")
ends("the apps")

# A closer look: one agent, what it last said, and a note to it.
boot("look", dict(t="agents.begin"), *agents, dict(t="agents.end", total=len(ids), tab="desk-1"), dict(t="chief.keys", ids=["w9"]),
     dict(t="turn.started", agentId="w9"))
sim.rx(820, [dict(t="turn.done", agentId="w9"), dict(t="summary", agentId="w9", text="Tests passed.", recap="All 12 checkout tests passed.")])
slide(1200, True)
look(1600, sim.hit("follow", "w9"))
check(page() == "agent" and "All 12 checkout tests passed." in " ".join(texts(sim.screen())), "a hold shows its answer")
sim.rx(2700, [dict(t="needs", total=1, items=[need("away", "w4", "Wait?")])])
sim.cmd({"at": 5500})
check(sim.hit("follow", "w9") and not {"Wait?", "Checkout migration 04"} & set(texts(sim.screen())), "another agent's question does not come over it")
capture("26-look")
press(6100, 360, 349)
sim.cmd({"at": 6330})
check(mic() and ring(366), "a tap talks to it")
stroke_up(6530, start=694)
check(not mic() and page() == "agent", "a stroke up discards the note")
slide(7000, False)
check(page() == "live" and "w9" in keys(), "a swipe goes back to the grid")
ends("the look")

# The library spans the person's computers. A full roster of 100 is all there to scroll through.
for total, working in ((172, 25), (100, 100), (165, 165)):
    sim = Sim(f"library-{total}")
    sim.cmd({"at": 0, "host": True})
    sim.cmd({"at": 0})
    welcome = dict(FIXTURE[0], features=FIXTURE[0]["features"] + ["player", "player.library"])
    sim.rx(300, [welcome, *READY, FIXTURE[1]])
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
    for step in range(35):
        t += 400
        now = set(keys())
        check(0 < len(now) <= 9, "a grid of nine")
        if now <= seen:
            break
        seen |= now
        scroll(t, 500, 180)
    check(len(seen) == min(total, 100) and len(seen & {library[i]["id"] for i in active}) == min(working, 100),
          f"{total} agents, {working} at work: every one the roster holds is there")
    ends("the library")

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

#!/usr/bin/env bash
# The Pro sim (pro_sim.c): the Pro's own firmware built for the host and driven over JSON lines, as the dial eval's
# tier A drives it. Builds it with pro_sim.sh, then checks the hello, the link's idle tick, a pick by touch from the
# Harness card, the screen answer (with text JSON cannot carry as it is) and the screen in each answer that drew, the
# png, a refused clip, Talk's own screens through an old daemon's live words (#5804), a sanitizer fault and the tasks the
# sim cannot schedule. Needs cJSON at $IDF_PATH, as run.sh, and Pillow, as pro_sim.sh.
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
    def __init__(self, name):
        self.stderr = os.path.join(out, name + ".stderr")
        with open(self.stderr, "wb") as err:
            self.p = subprocess.Popen([sim_bin], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=err)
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
answers = [sim.cmd({"at": 0, "host": True}), sim.cmd({"at": 0})]
hello = next((m for m in sim.sent if m.get("t") == "hello"), {})
check(hello.get("board") == "pro", f"the hello names board pro: {hello}")
caps = {"swarms": "members-v1", "recap": "long-v1", "activity": "steps-v1", "stats": "turn-v1", "player": "library-v1",
        "ota": "v1", "appFilter": "v1", "questionTier": "v1", "appCards": "v1", "needs": "v1"}
check(all(hello.get(k) == v for k, v in caps.items()), f"the hello names its capabilities: {hello}")
check(type(answers[1]["next"]) is int and answers[1]["next"] > 0, f"next is a time after 0: {answers[1]['next']}")

# 2. Idle tick: with nothing to draw, the link's reader still wakes within 100 ms.
a = sim.rx(300, FIXTURE[:1])
check(a["next"] <= 400, f"after the welcome the next wake is at most the link's idle tick: {a['next']}")

# 3. A pick through touches: from the Harness card to its tabs and back by Apps, a swipe to Claude's card, the tap;
# the ring lands after the pick.
sim.rx(300, FIXTURE[1:RING_AT])
t = 1000
sim.cmd({"at": t})
harness = sim.hit("home_tabs", "harness")
check(harness is not None and sim.hit("home_apps") is None, "Home opens on the app list: the Harness card, no pill")
if harness:
    sim.tap(t, harness)   # the Harness card: its tabs, with the pill
    t += 500
pill = sim.hit("home_apps")
check(pill is not None, "the tabs show the pill's Apps cell")
if pill:
    sim.tap(t, pill)      # Apps: back on the Harness card
    t += 500
check(sim.hit("home_apps") is None and sim.hit("home_tabs", "harness") is not None, "Apps leads back to the Harness card")
card = sim.hit("pick_app")
for _ in range(4):
    if card is not None and card["id"] == "claude":
        break
    sim.cmd({"at": t + 200, "touch": [[1, 600, 360, t], [1, 480, 362, t + 50], [1, 360, 364, t + 100],
                                      [1, 240, 366, t + 150], [0, 240, 366, t + 200]]})
    t += 600
    card = sim.hit("pick_app")
check(card is not None and card["id"] == "claude", f"a swipe across Home reaches Claude's card: {card}")
home_hits = sim.screen()["hits"]   # the room draws none: a tap there talks, a swipe steps
if card:
    sim.tap(t, card)
    t += 500
check(any(m.get("t") == "app.pick" and m.get("app") == "claude" for m in sim.sent), "the tap sends app.pick claude")
sim.rx(t, FIXTURE[RING_AT:])
t += 100
sim.cmd({"at": t})
screen = sim.screen()
check(sim.drawn == screen, "the last answer that drew carries the screen as screen reads it")
want = {"view": "agent", "tab": "app", "tabId": "claude", "agent": RING[0]["id"]}
check(screen["stack"][-1] == want, f"the ring opens its first agent's room: {screen['stack']}")

# 4. screen: the apps with their rings, named hits, the drawn text.
claude = next((app for app in screen["apps"] if app["id"] == "claude"), {})
check(claude.get("count") == 2, f"apps gives Claude's count: {claude}")
check([(x["id"], x["name"], x["state"], x["failed"]) for x in claude.get("agents", [])]
      == [(m["id"], m["name"], "idle", False) for m in RING],
      f"apps gives Claude's agents with their names, states and failed flags: {claude}")
check(screen["appShown"] == "claude", f"appShown: {screen['appShown']}")
check(all(re.fullmatch(r"[a-z_]+", h["action"]) for h in home_hits) and
      {"pick_app"} <= {h["action"] for h in home_hits}, f"hits name their actions: {home_hits}")
check(any(RING[0]["name"] in r.get("text", "") for r in screen["runs"]), "the room draws its agent's name")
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
check(any("Say" in r.get("text", "") for r in screen["runs"]), "the room draws the odd name")

# 5. png: the scene rastered to a 720 x 720 PNG that decodes, its ground the room's (PH_AGENT_BG, #4900): every view paints its own ground
# over the theme canvas (ph_view.c), in the RGB565 ht_rgb makes of it, widened as write_png widens it.
png = os.path.join(out, "s.png")
check(sim.cmd({"png": png}).get("png") is True, "png answers true")
with open(os.path.join(fw, "main", "pod", "home", "ph.h"), encoding="utf-8") as f:
    ground = int(re.search(r"\bPH_AGENT_BG = (0x[0-9A-Fa-f]+)", f.read()).group(1), 16)
want = ((ground >> 19 & 31) * 255 // 31, (ground >> 10 & 63) * 255 // 63, (ground >> 3 & 31) * 255 // 31)
with Image.open(png) as im:
    im.load()
    check(im.format == "PNG" and im.mode == "RGB" and im.size == (720, 720), f"png writes a 720 x 720 RGB PNG: {im}")
    check(im.getpixel((0, 0)) == want, f"the png's ground is the room's: {im.getpixel((0, 0))} != {want}")

# 6. pcm: a clip the cable refuses (larger than a frame) ends the recording, and the render pass after it shows that
# in the same answer, as rx, touch and button do.
t += 3000
sim.cmd({"at": t + 80, "touch": [[1, 360, 360, t], [0, 360, 360, t + 80]]})   # a tap in the room talks
t += 900   # past the 700 ms a recorder that stopped by itself is judged after
sim.cmd({"at": t})
check(sim.screen()["stack"][-1]["view"] == "talk", "a tap in the room opens Talk")
a = sim.cmd({"at": t, "pcm": base64.b64encode(bytes(8194)).decode()})
check(sim.sent[-1].get("t") == "voice.abort", f"a refused clip aborts the utterance: {sim.sent[-1]}")
check(a["drawn"] and sim.screen()["stack"][-1]["view"] != "talk", f"a refused clip leaves Talk at once: {a}")

# 7. An old daemon's live words (#5804): a daemon from before #5804 still streams a Pro's Talk turn and sends
# voice.partial while it is spoken. The Pro draws Talk's own screens through it: listening, then sending, and the turn
# that begins releases Talk at once, with no words held on the glass first.
t += 3000
sim.cmd({"at": t + 80, "touch": [[1, 360, 360, t], [0, 360, 360, t + 80]]})   # a tap in the room talks
t += 900
sim.cmd({"at": t})
begin = next((m for m in reversed(sim.sent) if m.get("t") == "voice.begin"), {})
up, agent = begin.get("uploadId", ""), begin.get("agentId", "")
listening = sim.screen()
check(listening["stack"][-1]["view"] == "talk" and len(up) == 16 and agent, f"a tap in the room opens Talk: {begin}")


def texts(s):   # the text runs, in order: the pet's cells move with the clock, the words would be text
    return [r["text"] for r in s["runs"] if "text" in r]


words = "Open a new pull request"
sim.rx(t, [{"t": "voice.partial", "uploadId": up, "n": 1, "text": words, "stable": 4, "cut": False, "state": "live"}])
s = sim.screen()
check(s["stack"][-1]["view"] == "talk" and texts(s) == texts(listening),
      f"a voice.partial leaves Talk's listening screen as it was: {texts(s)} != {texts(listening)}")
t += 500
sim.cmd({"at": t + 80, "touch": [[1, 360, 360, t], [0, 360, 360, t + 80]]})   # the stop tap: Talk sends
t += 80
check(any(m.get("t") == "voice.end" and m.get("uploadId") == up for m in sim.sent), "the stop tap ends the upload")
sending = sim.screen()
check(sending["stack"][-1]["view"] == "talk", "Talk stays up, sending, until the turn begins")
sim.rx(t, [{"t": "voice.partial", "uploadId": up, "n": 2, "text": words + " for the login", "stable": 23, "cut": False,
            "state": "live"}])
s = sim.screen()
check(s["stack"][-1]["view"] == "talk" and texts(s) == texts(sending),
      f"a voice.partial leaves Talk's sending screen as it was: {texts(s)} != {texts(sending)}")
sim.rx(t, [{"t": "voice.transcript", "uploadId": up, "agentId": agent, "text": words + " for the login."},
           {"t": "turn.started", "agentId": agent, "text": "Reading"}])
sim.cmd({"at": t + 1})
s = sim.screen()
check(s["stack"][-1]["view"] == "agent" and not any(words in x for x in texts(s)),
      f"the turn that begins ends Talk at once, no words held first: {s['stack'][-1]}")
sim.p.stdin.close()
check(sim.p.wait(timeout=5) == 0, "the sim exits 0 at the end of its input")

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
print("test_pro_sim: hello, idle tick, pick, screen, png, talk and faults ok")
PY

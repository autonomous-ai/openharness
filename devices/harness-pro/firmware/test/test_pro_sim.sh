#!/usr/bin/env bash
# The Pro sim (pro_sim.c): the Pro's own firmware built for the host and driven over JSON lines, as the dial eval's
# Built with sanitizers. Replay cold starts, app filters, decisions, voice turns and Live against the production UI.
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


def swipe_up(sim, t):
    sim.cmd({"at": t + 190, "touch": [[1, 360, 694, t], [1, 360, 572, t + 100], [0, 360, 370, t + 190]]})

sim = Sim("pro")

# 1. Hello: the Pro greets a host that drives the port, with the capabilities pro_cable.c names.
answers = [sim.cmd({"at": 0, "host": True}), sim.cmd({"at": 0})]
hello = next((m for m in sim.sent if m.get("t") == "hello"), {})
check(hello.get("board") == "pro", f"the hello names board pro: {hello}")
check(hello.get("chief")=="v2" and type(hello.get("played")) is int and hello["played"]==1,
      "Chief v2 advertises numeric playback receipts")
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
sim = Sim("chief")
sim.cmd({"at":0,"host":True})
sim.cmd({"at":0})
sim.rx(300, FIXTURE[:1])
sim.rx(600,[{"t":"chief.ready"}])
sim.cmd({"at":800})
def capture(number):
    # Run with PRO_REVIEW_DIR for an unlabelled walkthrough of the actual rendered frames.
    copy = texts(sim.screen())
    if any(r["w"]==366 and r["h"]==366 for r in sim.screen()["runs"]):
        check(not copy,f"screen {number} never decorates Chief's ring with text")
    check(not any(re.match(r'^(Tap |Hold for |Swipe |Say |Answer or say |I’ll listen after )',t)
                  for t in copy),f"screen {number} describes the work without coaching a gesture")
    folder = os.getenv("PRO_REVIEW_DIR")
    if folder:
        os.makedirs(folder, exist_ok=True)
        sim.cmd({"png":os.path.join(folder, number + ".png")})
def quiet_home():
    return sim.hit("chief") is not None and not any(t for t in texts(sim.screen()) if not t.isdigit())
def on_light():
    screen = sim.screen()
    # Only the ring moves. No run paints a meter or activity dots inside it.
    return (any(r["w"]==366 and r["h"]==366 and abs(r["y"]+183-356)<10 for r in screen["runs"]) and
            not any(280<r["x"]<440 and 270<r["y"]<442 for r in screen["runs"]) and
            not any(re.fullmatch(r"(?:[0-9]+s|End chat|Done|Follow up|Talk|Listening|Thinking|Cancel)",t)
                    for t in texts(screen)) and not any(h["y"]>=580 for h in screen["hits"]))
def light_frame():
    path=os.path.join(out,"motion.png")
    sim.cmd({"png":path})
    with Image.open(path) as pic:
        rgb=pic.convert("RGB")
        check(max(m for _,m in rgb.crop((318,314,402,398)).getextrema())<40,"the light has an open center")
        return rgb.crop((180,179,540,535)).tobytes()
ready_ring=light_frame()
check(quiet_home(),"a resting Chief shows presence without instructions")
capture("01")
check(not any(r["y"]>=605 for r in sim.screen()["runs"]), "resting Chief has no bottom controls")
def slide(t,left):
    x,y=(610,110) if left else (110,610)
    sim.cmd({"at":t+160,"touch":[[1,x,330,t],[1,360,330,t+80],[0,y,330,t+160]]})
    sim.cmd({"at":t+220})
def press(t, x, y):
    sim.cmd({"at":t+90,"touch":[[1,x,y,t],[0,x,y,t+90]]})
    sim.cmd({"at":t+140})
def hold_light(t):
    sim.cmd({"at":t+650,"touch":[[1,360,354,t],[1,364,355,t+650]]})
    sim.cmd({"at":t+820,"touch":[[1,360,351,t+750],[0,360,351,t+820]]})
    sim.cmd({"at":t+850})
press(1000,360,290)
sim.cmd({"at":1350})
capture("02")
listening_ring=light_frame()
check(listening_ring!=ready_ring,"listening changes the shape of the ring")
sim.cmd({"at":1650})
check(listening_ring!=light_frame(),"the ring moves even before the first word")
check(on_light() and not texts(sim.screen()),"one tap animates Home without a new screen or controls")
voices=[m for m in sim.sent if m["t"]=="voice.begin"]
check(voices and voices[-1].get("agentId")=="@chief","the chief owns the microphone")
if voices:
    press(1800,360,320)
    sim.rx(2250,[dict(t="voice.transcript",agentId="",uploadId=voices[-1]["uploadId"]),dict(t="chief.thinking")])
    sim.cmd({"at":2400})
    capture("44")
    check(light_frame()!=listening_ring,"thinking changes the light itself")
    check(on_light(),"thinking stays on the same light")
    sim.rx(2600,[dict(t="chief.answer",id=913,text="Review the last failing check.",target="Delta")])
    sim.cmd({"at":2900})
    check("Send" in texts(sim.screen()) and "Delta" in texts(sim.screen()),"the exact recipient needs a confirmation")
    press(3400,537,641)
    press(3700,537,641)
    check([m.get("id") for m in sim.sent if m.get("op")=="confirm"]==[913],"one confirmation per proposal")
    sim.rx(4150,[dict(t="chief.answer",id=914,text="Sent to Delta.",target="")])
    sim.cmd({"at":4350})
    capture("03")
    check(not texts(sim.screen()),"the result waits for spoken delivery without flashing captions")
    press(4700,360,285)
    swipe_up(sim,5200)
    sim.cmd({"at":5600})
    check(any(m["t"]=="voice.abort" for m in sim.sent),"swiping discards a follow-up")
    slide(6000,True)
    check(sim.hit("chief") is None and "Tap to talk" not in texts(sim.screen()),"swipe left from Chief to Live")
    slide(6370,False)
    check(quiet_home(),"swipe right from Live to Chief")
    slide(6700,False)
    check("No decisions" in texts(sim.screen()),"Decisions is a permanent neighbor")
    slide(7000,True)
    sim.rx(7300,[dict(t="chief.cue",id=515)])
    sim.cmd({"at":7400})
    capture("04")
    check("Talk" not in texts(sim.screen()) and sim.hit("chief"),"a briefing uses the same light")
    sim.rx(7430,[dict(t="needs",total=1,items=[dict(id="q1",agentId="w3",ageS=5,kind="card",act="v",text="Wait for CI?",take=True)])])
    sim.cmd({"at":7480})
    capture("36")
    check(not sim.hit("inbox") and not texts(sim.screen()),"news never obscures a reply")
    def clip(t, ident, offset, size, n=320):
        data=struct.pack("<III",ident,offset,size)+bytes(n)
        body=bytes([1,2])+struct.pack("<H",len(data))+data
        wire=b"\xa5\x48"+body+struct.pack("<H",crc16(body))
        sim.cmd({"at":t,"rx":base64.b64encode(wire).decode()})
        return next(m["offset"] for m in reversed(sim.sent) if m["t"]=="chief.ack")
    check(clip(7500,514,0,640)==-1,"old speech is rejected")
    check(clip(7600,515,0,640)==320 and clip(7610,515,0,640)==320,"acks include the next byte even on resend")
    check(clip(7650,515,320,640)==640,"the last chunk goes to the speaker")
    press(7800,360,354)
    sim.cmd({"at":8170})
    check(clip(8190,515,320,640)==-1,"follow-up cuts off a late voice packet")
    initial=len([m for m in sim.sent if m["t"]=="voice.end"])
    def sample(t, level):
        wave=struct.pack("<hh",-level,level)*80
        sim.cmd({"at":t,"pcm":base64.b64encode(wave).decode()})
    for t in range(8200,9000,10): sample(t,4000)
    for t in range(9000,9800,10): sample(t,0)
    check(len([m for m in sim.sent if m["t"]=="voice.end"])==initial,"a short pause keeps listening")
    for t in range(9800,10300,10): sample(t,4000)
    for t in range(10300,12500,10): sample(t,0)
    check(len([m for m in sim.sent if m["t"]=="voice.end"])==initial+1,"a full pause finishes the question exactly once")
    last=[m for m in sim.sent if m["t"]=="voice.begin"][-1]
    sim.rx(12700,[dict(t="voice.transcript",agentId="",uploadId=last["uploadId"]),dict(t="chief.answer",id=516,text="Second answer.",target="")])
    sim.cmd({"at":13000})
    sim.cmd({"at":13700,"touch":[[1,360,220,13010],[1,360,220,13600],[0,360,220,13700]]})
    sim.rx(13800,[dict(t="sleep")])
    sim.rx(14300,[dict(t="wake"),dict(t="needs",total=0,items=[])])
    sim.cmd({"at":14500})
    check(quiet_home() and "Second answer." not in texts(sim.screen()),"unlock returns to Chief with the last reply cleared")
    check(clip(14600,516,0,640)==-1,"old speech stays silent after unlock")
    # A live decision replaces idle, and never replaces the control already under a finger.
    def focus(ref,kind="ci",name="Atlas",line="CI failed. Should we hold the release?"):
        return dict(t="chief.focus",id=ref,kind=kind,name=name,line=line,row="q1",draft=True,count=2,watched=1,finished=9)
    sim.rx(14650,[focus(22)])
    sim.cmd({"at":14700})
    capture("05")
    check(quiet_home() and on_light() and not texts(sim.screen()),"an incoming priority changes only the light")
    before_reply = sum(m["t"]=="voice.begin" for m in sim.sent)
    slide(14710,False)
    press(14940,599,158)
    check("Atlas" in texts(sim.screen()) and not on_light(),"Decisions can show a priority without a matching tray row")
    capture("54")
    sim.cmd({"at":15100,"touch":[[1,360,462,15100]]})
    sim.rx(15120,[focus(23)])
    sim.cmd({"at":15200,"touch":[[0,360,462,15200]]})
    check(on_light() and not texts(sim.screen()) and before_reply==sum(m["t"]=="voice.begin" for m in sim.sent) and not any(m.get("op")=="draft" for m in sim.sent),
          "an incoming replacement cannot inherit a tap")
    slide(15210,False)
    press(15440,599,158)
    press(15590,360,462)
    entered = [m for m in sim.sent if m["t"]=="voice.begin"]
    check(len(entered)==before_reply+1 and entered[-1].get("agentId")=="@chief" and
          entered[-1].get("focusId")==23 and "replyId" not in entered[-1],
          "one tap speaks to Chief about the visible decision without sending to an agent")
    check(on_light() and not texts(sim.screen()),"dictating a pinned reply returns to the light")
    capture("35")
    sim.rx(15740,[focus(24,"question","Delta","Wait for the build?")])
    sim.cmd({"at":15770})
    check(on_light() and not texts(sim.screen()),"another decision stays off a pinned reply")
    press(15780,360,178)
    sim.rx(15950,[dict(t="voice.transcript",agentId="",uploadId=entered[-1]["uploadId"]),
                  dict(t="chief.answer",id=921,text="Hold the release until checks pass.",target="Atlas")])
    sim.cmd({"at":16000})
    capture("06")
    check({"Send","Atlas"}.issubset(texts(sim.screen())),"the spoken reply waits for Send to the original agent")
    press(16300,120,645)
    swipe_up(sim,16600)
    check([m.get("id") for m in sim.sent if m.get("op")=="later"]==[24],"snooze the next decision after cancelling a reply")
    sim.rx(17000,[dict(t="chief.focus",id=24,kind="",name="",line="",row="",draft=False,count=0,watched=1,finished=10)])
    sim.cmd({"at":17040})
    capture("07")
    check(quiet_home(),"snooze clears the alert without a message")
    sim.cmd({"at":17730,"touch":[[1,360,220,17060],[1,360,220,17700],[0,360,220,17730]]})
    press(17800,360,260)
    check(on_light(),"one tap starts a hands-free conversation")
    before=[m for m in sim.sent if m["t"]=="voice.begin"]
    press(19100,360,320)
    sim.rx(19400,[dict(t="voice.transcript",agentId="",uploadId=before[-1]["uploadId"]),dict(t="chief.answer",id=923,text="Codex has 18% left. It resets at 4 PM.",target="")])
    sim.cmd({"at":19700})
    check(not texts(sim.screen()),"nothing flashes below the light while speech loads")
    check(clip(19800,923,0,320)==320,"the chat answer plays")
    sim.cmd({"at":20100})
    sim.cmd({"at":20900})
    capture("08")
    check(not texts(sim.screen()),"no transcript when the microphone reopens")
    check(len([m for m in sim.sent if m["t"]=="voice.begin"])==len(before)+1,"after the answer, listen once without a second tap")
    # An 80 ms clipped mic-open burst followed by quiet must not send an empty follow-up.
    resumes = sum(m["t"]=="voice.end" for m in sim.sent)
    check(on_light(), "one listening cue is enough")
    for t in range(20910,24010,10):
        if t<20990:
            sim.cmd({"at":t,"pcm":base64.b64encode(struct.pack("<hh",-32768,32767)*80).decode()})
        else: sample(t,190)
    check(on_light(),"no clock on Home after three seconds")
    check(sum(m["t"]=="voice.end" for m in sim.sent)==resumes and on_light(),
          "microphone startup after an answer cannot end the second turn at 2.45 seconds")
    sim.cmd({"at":29000})
    check(on_light() and not texts(sim.screen()),"the spoken answer stays off the glass past seven seconds")
    swipe_up(sim,29300)
    sim.cmd({"at":29800})
    check(quiet_home() and any(m["t"]=="voice.abort" for m in sim.sent),"Swipe up discards the open turn")
    idle=sum(m["t"]=="voice.begin" for m in sim.sent)
    sim.rx(30100,[focus(25),dict(t="chief.cue",id=924)])
    check(clip(30300,924,0,320)==320,"an incoming decision can speak without a tap")
    check(sum(m["t"]=="voice.begin" for m in sim.sent)==idle,"the mic stays off until the speaker finishes")
    sim.cmd({"at":30700})
    sim.cmd({"at":31500})
    check(sum(m["t"]=="voice.begin" for m in sim.sent)==idle+1,"a spoken alert starts one hands-free turn after playback")
    capture("48")
    just_opened = next(m for m in reversed(sim.sent) if m["t"]=="voice.begin")
    check(just_opened.get("agentId")=="@chief" and "focusId" not in just_opened and on_light() and not texts(sim.screen()),
          "a follow-up to an alert goes to Chief on a clear ring")
    discards=sum(m["t"]=="voice.abort" for m in sim.sent)
    sim.rx(33300,[dict(t="sleep")])
    sim.cmd({"at":33700})
    check(sum(m["t"]=="voice.abort" for m in sim.sent)==discards+1,"locking the Mac discards the open chat")
    sim.rx(34500,[dict(t="wake")])
    sim.cmd({"at":35100})
    check(quiet_home() and "Atlas" not in texts(sim.screen()),"the previous priority clears on lock")
    check(any(m.get("op")=="window" for m in sim.sent),"Pro offers receive credits")
    sim.rx(35500,[dict(t="chief.today",receipt=123,turns=29,commits=8,passed=115,failures=3,tokens=92000,minutes=0,goal="Checkout launch",review="Waiting for Atlas to pass",armed=True),dict(focus(72),group=3)])
    sim.cmd({"at":35800})
    capture("09")
    check(any(m.get("op")=="receipt" and m.get("id")==123 for m in sim.sent),"one acknowledgment after decoding the last packet in a window")
    check(on_light() and not texts(sim.screen()),"a shared failure stays off Home")
    slide(36050,False)
    capture("12")
    check("Decisions" in texts(sim.screen()) and not {"Cancel","Listen","Today"}.intersection(texts(sim.screen())),"a shared decision stays about the question")
    slide(38090,True)
    check(on_light() and not texts(sim.screen()),"closing Decisions returns to the light")
    # The light is still Chief. A request for a plan goes to the full conversation.
    # On amber the second tap can open the priority until 250 ms after the lift.
    press(38330,360,240)
    sim.cmd({"at":38680})
    check(sim.screen()["mic"],"one tap after Decisions starts the microphone on amber")
    plan_voice = next(m for m in reversed(sim.sent) if m["t"]=="voice.begin")
    check(plan_voice.get("agentId")=="@chief" and "focusId" not in plan_voice and
          on_light(),"talk to Chief freely without dictating a reply")
    press(38700,360,240)
    sim.rx(39000,[dict(t="voice.transcript",agentId="",uploadId=plan_voice["uploadId"]),
                  dict(t="chief.answer",id=932,text="Fix checkout. After tests pass, Delta: Review Atlas changes. Read only. Report blockers.",target="Atlas",first="Fix checkout.",reviewer="Delta",next="Review Atlas changes. Read only. Report blockers.")])
    sim.cmd({"at":39300})
    capture("13")
    check("Atlas" in texts(sim.screen()) and "Delta" in texts(sim.screen()) and "After tests pass" in texts(sim.screen()) and "Send plan" in texts(sim.screen()),"the two-step plan shows both recipients and its condition")
    press(39500,543,646)
    check(len([m for m in sim.sent if m.get("op")=="confirm" and m.get("id")==932])==1,"one tap confirms both reviewed steps")
    sim.rx(39900,[dict(t="chief.answer",id=933,text="Sent.",target=""),dict(t="chief.live",claude="Weekly · 2 agents",codex="Weekly · 12 agents",claudeLeft=0,codexLeft=49,claudeReset="Tue 22:00",codexReset="Fri 13:00",merged=3,failing=1,pending=2,coverage="7 PRs checked")])
    sim.cmd({"at":40200})
    capture("10")
    slide(40500,False)
    check("Decisions" in texts(sim.screen()) and "49% left" not in texts(sim.screen()),"an incoming limit update stays off Decisions")
    # A conversation stays with the person for the entire walk. A send alone never opens the mic.
    slide(42900,True)
    press(43500,360,260)
    sim.cmd({"at":43980})
    check(sim.screen()["mic"],"the mic is ready for the first question after leaving Decisions")
    def voice_count():
        return sum(m["t"]=="voice.begin" for m in sim.sent)
    def finish(t, answer):
        last=next(m for m in reversed(sim.sent) if m["t"]=="voice.begin")
        press(t,360,320)
        sim.rx(t+250,[dict(t="voice.transcript",agentId="",uploadId=last["uploadId"]),answer])
        sim.cmd({"at":t+390})
    def hear(t,ident):
        check(clip(t,ident,0,320)==320,f"play the walk one turn at a time at {t}")
        sim.cmd({"at":t+280})
        sim.cmd({"at":t+1000})
    start=voice_count()
    first=dict(t="chief.answer",id=940,text="Atlas asks, Run tests now?",target="",asker="Atlas",question="Run tests now?",remaining=2)
    finish(44900,first)
    hear(45400,940)
    capture("15")
    check(on_light() and not texts(sim.screen()),"spoken questions have no name, count or caption on Home")
    finish(46800,dict(t="chief.answer",id=941,text="Run them now.",target="Atlas",remaining=2,voiceReply=True))
    check(on_light() and not texts(sim.screen()),"no draft UI before the readback")
    hear(47400,941)
    capture("16")
    check(voice_count()==start+2 and sim.screen()["mic"] and not texts(sim.screen()),
          "after a complete reply readback, listen automatically for a decision")
    check([m.get("proposalId") for m in sim.sent if m["t"]=="voice.begin"][-1]==941,
          "only the read-back proposal is eligible for spoken confirmation")
    finish(48600,dict(first,id=942,asker="Delta",question="Wait for review?",text="Sent. Delta asks, Wait for review?",remaining=1))
    hear(49300,942)
    check(voice_count()==start+3 and on_light() and not texts(sim.screen()),"resume on the light after Send without another tap")
    finish(50600,dict(t="chief.answer",id=943,text="Wait for review.",target="Delta",remaining=1,voiceReply=True))
    hear(51200,943)
    check(on_light() and not texts(sim.screen()) and sim.screen()["mic"],"another readback, another open mic")
    finish(52500,dict(t="chief.answer",id=944,text="2 replies sent. I'll watch for results.",target="",remaining=0))
    hear(53200,944)
    check(voice_count()==start+5 and on_light(),"after the last Send the conversation continues")
    check([m.get("proposalId") for m in sim.sent if m.get("proposalId")]==[941,943],"one voice turn for each readback")
    single=voice_count()
    finish(55200,dict(first,id=945,remaining=100))
    hear(55800,945)
    check(on_light() and not texts(sim.screen()),"even a hundred questions leave the ring clear")
    check(voice_count()==single+1 and sim.screen()["mic"],"the next answer needs no touch")
    swipe_up(sim,57000)

    # Both hands busy. One short tap, then ONLY sound and replies for more than 90 seconds.
    # A 19-second think before each sentence must still leave time to finish speaking.
    start=voice_count()
    press(57800,360,270)
    sim.cmd({"at":58150})
    sent=sum(m["t"]=="voice.end" for m in sim.sent)
    for i in range(5):
        t=58200+i*22400
        check(voice_count()==start+i+1 and on_light(),
              f"turn {i+1} starts listening with a fresh 20s")
        check(not {"Done","Follow up"}.intersection(texts(sim.screen())),"no other buttons to figure out")
        for a in range(t,t+400,10): sample(a,0)
        # Quiet describes the room. The USB host still sends its regular keepalive.
        for n in (5000,10000,15000): sim.rx(t+n,[dict(t="ping")])
        sim.cmd({"at":t+18900})
        check(on_light(),"19 seconds of quiet still leaves room to speak")
        for a in range(t+19000,t+20500,10): sample(a,4000)
        if i:
            check(not texts(sim.screen()) and on_light(),
                  "the last answer stays off the glass while speaking the follow-up")
        for a in range(t+20500,t+21800,10): sample(a,0)
        check(sum(m["t"]=="voice.end" for m in sim.sent)==sent+i+1,"a natural pause completes each turn once")
        last=next(m for m in reversed(sim.sent) if m["t"]=="voice.begin")
        sim.rx(t+21800,[dict(t="voice.transcript",agentId="",uploadId=last["uploadId"]),
                        dict(t="chief.answer",id=950+i,text="All clear.",target="")])
        sim.cmd({"at":t+21900})
        check(not texts(sim.screen()),
              "no transcript on any spoken turn")
        clip(t+22000,950+i,0,320)
        sim.cmd({"at":t+22100})
        sim.cmd({"at":t+22400})
    aborted=sum(m["t"]=="voice.abort" for m in sim.sent)
    for n in (175000,180000,185000): sim.rx(n,[dict(t="ping")])
    sim.cmd({"at":189800})
    check(on_light(),"still listening just before 20 seconds")
    sim.cmd({"at":190500})
    check(sum(m["t"]=="voice.abort" for m in sim.sent)==aborted+1 and
          sum(m["t"]=="voice.end" for m in sim.sent)==sent+5 and quiet_home() and not sim.screen()["mic"],
          "20 seconds of silence closes the mic without transcribing an empty turn")
    press(190780,360,252)
    sim.cmd({"at":191130})
    for t in range(191150,191400,10): sample(t,320)
    for t in range(191400,192700,10): sample(t,190)
    check(sum(m["t"]=="voice.end" for m in sim.sent)==sent+6,"an immediate quiet 250 ms answer in a room survives microphone startup")
    last=next(m for m in reversed(sim.sent) if m["t"]=="voice.begin")
    sim.rx(192720,[dict(t="voice.transcript",agentId="",uploadId=last["uploadId"]),dict(t="chief.end")])
    sim.cmd({"at":192850})
    check(quiet_home() and not sim.screen()["mic"],"a spoken sign-off works before the silence deadline")
    press(193000,360,252)
    for t in range(193200,193500,10): sample(t,0)
    for t in (196000,201000,206000): sim.rx(t,[dict(t="ping")])
    # Speech already starting when 20s elapses needs enough samples for the activity detector.
    for t in range(213040,213500,10): sample(t,4000)
    for t in range(213500,214810,10): sample(t,0)
    check(sum(m["t"]=="voice.end" for m in sim.sent)==sent+7,"finish a word started in the last tenth of a second")
    last=next(m for m in reversed(sim.sent) if m["t"]=="voice.begin")
    sim.rx(214900,[dict(t="voice.transcript",agentId="",uploadId=last["uploadId"]),dict(t="chief.end")])
    sim.cmd({"at":216000})
    check(quiet_home() and voice_count()==start+8,
          "a spoken sign-off returns to the current priority without a new listening turn")
check(not any(m["t"]=="agent.open" for m in sim.sent),"briefings never open random chats")
sim.p.stdin.close()
check(sim.p.wait(timeout=5)==0,"Chief exits cleanly")

def played():
    return [m for m in sim.sent if m["t"]=="chief.played"]

# The speaker still owns the buffer when the last byte is acknowledged.
sim=Sim("playback")
sim.cmd({"at":0,"host":True})
sim.rx(300,FIXTURE[:1])
cue=dict(t="chief.cue",id=2147483647)
sim.rx(400,[dict(t="chief.ready"),cue])
check(clip(500,cue["id"],0,6400,3200)==3200,"first half accepted")
sim.rx(510,[cue])
check(clip(520,cue["id"],3200,6400,3200)==6400,"a repeated cue preserves its transfer")
check(clip(530,cue["id"],3200,6400,3200)==6400,"a repeated last chunk is acknowledged")
sim.cmd({"at":710})
check(not played(),"no receipt before the full 200 ms clip plays")
sim.cmd({"at":850})
success=dict(t="chief.played",id=cue["id"],ok=True)
check(played()==[success] and played()[0]["ok"] is True,"one boolean receipt echoes the cue ID")
sim.rx(900,[cue])
check(clip(910,cue["id"],3200,6400,3200)==6400,"the final ack survives a late retry")
sim.cmd({"at":1250})
check(played()==[success] and voice_count()==0,"a greeting never replays or opens a mic")
sim.cmd({"at":1260,"speaker":False})
sim.rx(1270,[dict(t="chief.cue",id=69)])
check(clip(1280,69,0,320)==-1 and clip(1290,69,0,320)==-1,"a refused start stays refused on retry")
check(played()==[success,dict(t="chief.played",id=69,ok=False)],"a refusal cannot reuse the last success")
sim.cmd({"at":1300,"speaker":True})
for i,reason in enumerate(("failure","touch","sleep")):
    t=1500+i*1000
    sim.rx(t,[focus(91),dict(t="chief.cue",id=70+i)])
    check(clip(t+10,70+i,0,4096,4096)==4096,"cue queued before "+reason)
    if reason=="failure": sim.cmd({"at":t+50,"speaker":False})
    if reason=="touch": slide(t+50,True)
    if reason=="sleep": sim.rx(t+50,[dict(t="sleep")])
    sim.cmd({"at":t+500})
    check(len(played())==3+i and played()[-1]==dict(t="chief.played",id=70+i,ok=False)
          and played()[-1]["ok"] is False and not voice_count(),reason+" reports failure once and keeps the mic shut")
    if reason=="failure": sim.cmd({"at":t+550,"speaker":True})
    if reason=="touch": slide(t+550,False)
    if reason=="sleep": sim.rx(t+550,[dict(t="wake")])
sim.p.stdin.close()
check(sim.p.wait(timeout=5)==0,"playback replay exits cleanly")

# One cue straddles a session change. Its old receipt must never reach a new host.
for moved in (False,True):
    sim=Sim("cue-move" if moved else "cue-replug")
    sim.cmd({"at":0,"host":True})
    sim.rx(300,FIXTURE[:1])
    sim.rx(400,[dict(t="chief.ready"),focus(92),dict(t="chief.cue",id=73)])
    for offset in range(0,20480,4096):
        check(clip(410,73,offset,20480,4096)==offset+4096,"buffer a cue longer than the unplug grace period")
    if moved:
        sim.rx(470,[dict(FIXTURE[0],machine=dict(id="another",name="Other"))])
    else:
        sim.cmd({"at":470,"host":False})
        sim.cmd({"at":930,"host":True})
        sim.rx(950,FIXTURE[:1])
    sim.cmd({"at":1400})
    check(not played() and not voice_count(),"a new session drops the old cue and its mic window")
    sim.rx(1500,[dict(t="chief.ready"),dict(t="chief.cue",id=73)])
    check(clip(1510,73,0,4096,4096)==4096,"a new session can reuse a cue ID")
    if not moved: sim.rx(1560,FIXTURE[:1])   # same host's keepalive
    sim.cmd({"at":1720})
    check(played()==[dict(t="chief.played",id=73,ok=True)],"one receipt on the new link")
    if moved:
        sim.rx(1730,FIXTURE[:1])   # host changes between the receipt and the mic
        sim.rx(2000,[dict(t="chief.ready"),dict(t="chief.cue",id=74)])
        check(not voice_count() and clip(2010,74,0,320)==320,"cancel the old mic invitation without blocking the next cue")
    sim.p.stdin.close()
    check(sim.p.wait(timeout=5)==0,"cue session replay exits cleanly")

# A recording and a draft, like a playback receipt, belong to the connection that started them.
for state in ("recording", "draft"):
    for change in ("move", "replug", "restart"):
        case = f"{state}-{change}"
        sim = Sim(case)
        sim.cmd({"at": 0, "host": True})
        sim.rx(300, [FIXTURE[0], dict(t="chief.ready")])
        press(600, 360, 356)
        begin = next(m for m in sim.sent if m["t"] == "voice.begin")
        check(begin.get("agentId") == "@chief" and sim.screen()["mic"], case + " starts a Chief recording")
        if state == "draft":
            finish(1000, dict(t="chief.answer", id=819, text="Please start.", target="Atlas"))
        sim.rx(1500, FIXTURE[:1])   # a keepalive on the same link must preserve the turn
        sim.cmd({"at": 1700})
        check(sim.screen()["mic"] if state == "recording" else "Send" in texts(sim.screen()),
              case + " survives a keepalive")
        if change == "move":
            sim.rx(1800, [dict(FIXTURE[0], machine=dict(id="another", name="Other"))])
        elif change == "replug":
            sim.cmd({"at": 1800, "host": False})
            sim.cmd({"at": 2400, "host": True})
            sim.rx(2500, FIXTURE[:1])
        else:
            # An unnumbered frame on a numbered link signals a daemon restart.
            sim.cmd({"at": 1800, "rx": base64.b64encode(frame(dict(t="ping"))).decode()})
            sim.rx(2500, FIXTURE[:1])
        sim.rx(2600, [dict(t="chief.ready")])
        sim.cmd({"at": 2850})
        check(quiet_home() and not sim.screen()["mic"], case + " retires the previous conversation")
        if state == "draft":
            press(3000, 537, 641)   # former Send location
            check(not any(m.get("op") == "confirm" for m in sim.sent), case + " cannot confirm the old draft")
        else:
            press(3000, 360, 356)
            voices = [m for m in sim.sent if m["t"].startswith("voice.")]
            check([m["t"] for m in voices] == ["voice.begin", "voice.begin"] and
                  voices[-1].get("agentId") == "@chief" and voices[-1]["uploadId"] != begin["uploadId"] and
                  sim.screen()["mic"], case + " starts fresh without sending or cancelling the old upload on the new link")
        sim.p.stdin.close()
        check(sim.p.wait(timeout=5) == 0, case + " exits cleanly")

# Spoken notifications invite a reply only after successful playback.
sim=Sim("cue")
sim.cmd({"at":0,"host":True})
sim.cmd({"at":0})
sim.rx(300,FIXTURE[:1])
sim.rx(600,[dict(t="chief.ready"),dict(t="chief.cue",id=960)])
check(clip(700,960,0,320)==320,"greeting can play")
sim.cmd({"at":1000})
sim.cmd({"at":1500})
sim.rx(1700,[focus(80,"ci"),dict(t="chief.cue",id=961)])
check(clip(1800,961,0,640)==320,"partial speech waits")
sim.cmd({"at":2200})
check(on_light() and not texts(sim.screen()),"an alert never flashes while its audio arrives")
check(voice_count()==0,"neither a greeting nor an incomplete notification opens the mic")
check(played()==[dict(t="chief.played",id=960,ok=True)],"partial speech produces no receipt")
check(clip(2300,961,320,640)==640,"the notification finishes")
sim.cmd({"at":2350})
check(on_light() and not texts(sim.screen()),"an alert speaks with just the light")
sim.cmd({"at":2800})
sim.cmd({"at":3100})
check(voice_count()==1,"spoken notification invites a reply")
check([m["t"] for m in sim.sent if m.get("id")==961 or m["t"]=="voice.begin"]==
      ["chief.ack","chief.ack","chief.played","voice.begin"],"playback follows both chunk acks and precedes the mic")
for t in range(3210,4210,10): sample(t,4000)
for t in range(4210,5410,10): sample(t,0)
check(sum(m["t"]=="voice.end" for m in sim.sent)==1,"speech after an alert ends without touch")
last=next(m for m in reversed(sim.sent) if m["t"]=="voice.begin")
sim.rx(5500,[dict(t="voice.transcript",agentId="",uploadId=last["uploadId"]),
             dict(t="chief.answer",id=962,text="One test failed.",target="")])
hear(5680,962)
check(voice_count()==2 and on_light() and not texts(sim.screen()),"Chief answers then listens again")
for t in (12000,17000): sim.rx(t,[dict(t="ping")])
# A room sound tripped the detector thirteen seconds into a real automatic turn.
for t in range(18600,18820,10): sample(t,3000)
for t in range(18820,20100,10): sample(t,0)
last=next(m for m in reversed(sim.sent) if m["t"]=="voice.begin")
sim.rx(20200,[dict(t="voice.error",uploadId=last["uploadId"],message="Didn't catch that")])
sim.cmd({"at":20600})
check(on_light() and not texts(sim.screen()) and voice_count()==3,
      "an empty recognition keeps the rest of the same quiet window")
for t in (22000,26000): sim.rx(t,[dict(t="ping")])
check(on_light(),"the reply renewed all twenty seconds")
sim.cmd({"at":27100})
check(voice_count()==3 and quiet_home() and sum(m["t"]=="voice.abort" for m in sim.sent)==1,
      "quiet after a notification ends the conversation")
sim.cmd({"at":28200,"touch":[[1,360,194,27500],[1,360,194,28100],[0,360,194,28200]]})
sim.rx(28400,[dict(t="chief.cue",id=963)])
check(clip(28500,963,0,320)==-1,"muted announcements are silent")
sim.cmd({"at":29700})
check(voice_count()==3 and on_light() and not texts(sim.screen()),"muted announcements use only the light and cannot open the mic")
sim.cmd({"at":30700,"touch":[[1,360,194,30000],[1,360,194,30600],[0,360,194,30700]]})
sim.rx(31100,[dict(t="needs",total=1,items=[dict(id="q1",agentId="a2",ageS=5,kind="card",act="v",text="Hold?",take=True)]),
              focus(81),dict(t="chief.cue",id=964)])
hear(31500,964)
check(voice_count()==4,"the next alert invites a question after unmuting")
end_count=sum(m["t"]=="voice.end" for m in sim.sent)
press(32700,360,194)
press(32860,360,194)
check(on_light() and not texts(sim.screen()) and any(m.get("op")=="news" for m in sim.sent)
      and end_count==sum(m["t"]=="voice.end" for m in sim.sent) and sum(m["t"]=="voice.abort" for m in sim.sent)==2,
      "double tap in the reply window asks for the news without an empty recording or a card")
sim.rx(33200,[dict(t="chief.answer",id=965,text="Atlas asks, Hold?",asker="Atlas",question="Hold?",remaining=1,target="")])
hear(33400,965)
check(voice_count()==5 and sim.screen()["mic"] and on_light() and not texts(sim.screen()),
      "hearing the news opens a fresh conversation with only the light")
check(played()==[dict(t="chief.played",id=i,ok=True) for i in (960,961,964)],
      "answers and rejected muted cues never get playback receipts")
sim.p.stdin.close()
check(sim.p.wait(timeout=5)==0,"the voice notification replay exits cleanly")

sim=Sim("readback-failure")
sim.cmd({"at":0,"host":True})
sim.rx(300,FIXTURE[:1])
sim.rx(600,[dict(t="chief.ready")])
press(1000,360,356)
finish(2000,dict(t="chief.answer",id=973,text="Wait for review.",target="Delta",voiceReply=True))
check(clip(2500,973,0,4096,4096)==4096,"start the voice confirmation readback")
sim.cmd({"at":2550,"speaker":False})
sim.cmd({"at":3200})
check(not played() and voice_count()==1 and not sim.screen()["mic"] and "Send" in texts(sim.screen()),
      "a failed readback leaves the draft for a tap and cannot open a voice confirmation")
sim.p.stdin.close()
check(sim.p.wait(timeout=5)==0,"readback replay exits cleanly")

sim=Sim("fallback")
sim.cmd({"at":0,"host":True})
sim.cmd({"at":0})
sim.rx(300,FIXTURE[:1])
sim.rx(600,[dict(t="chief.ready")])
sim.cmd({"at":800})
press(1000,360,356)
finish(2000,dict(t="chief.answer",id=971,text="Three checks passed.",target=""))
check(not texts(sim.screen()),"no caption before speech starts")
sim.cmd({"at":9400})
check("Three checks passed." in texts(sim.screen()),"a missing clip leaves a readable answer")
sim.cmd({"at":10400,"touch":[[1,360,356,9700],[1,360,356,10300],[0,360,356,10400]]})
press(10800,360,356)
finish(11800,dict(t="chief.answer",id=972,text="Nine agents ready.",target=""))
capture("49")
check("Nine agents ready." in texts(sim.screen()),"a muted answer is readable immediately")
sim.p.stdin.close()
check(sim.p.wait(timeout=5)==0,"the muted reply replay exits cleanly")

sim=Sim("return")
sim.cmd({"at":0,"host":True})
sim.cmd({"at":0})
sim.rx(300,FIXTURE[:1])
sim.rx(500,[dict(t="chief.ready")])
sim.cmd({"at":800})
sim.rx(1000,[dict(t="sleep")])
sim.cmd({"at":1200})
def display_requests():
    return sum(m.get("t")=="chief.control" and m.get("op")=="wakeDisplay" for m in sim.sent)
check(display_requests()==0,"sleep itself leaves the Mac alone")
press(1450,360,290)
sim.cmd({"at":1750})
capture("33")
check(display_requests()==1 and texts(sim.screen())==["Waiting for Mac"] and not sim.hit("chief"),
      "a dark touch requests the Mac display, with no premature conversation")
press(1970,360,290)
check(display_requests()==1 and not any(m["t"]=="voice.begin" for m in sim.sent),
      "a second touch while waiting neither wakes twice nor opens the mic")
sim.rx(6000,[dict(t="ping")])
press(6800,360,290)
check(display_requests()==2,"still waiting after five seconds allows another deliberate wake")
sim.rx(7300,[dict(t="wake"),dict(t="chief.focus",id=72,kind="question",name="Atlas",line="Ship now?",
                              row="q1",draft=True,count=1,watched=0,finished=3)])
sim.cmd({"at":7600})
capture("34")
check(on_light() and not texts(sim.screen()) and not any(m["t"]=="voice.begin" for m in sim.sent),
      "a fresh decision on return changes only the light with the microphone off")
press(7900,360,260)
sim.cmd({"at":8250})
check([m.get("agentId") for m in sim.sent if m["t"]=="voice.begin"]==["@chief"] and
      on_light(),"one fresh tap opens Chief")
sim.rx(8600,[dict(t="agents.begin"),RING[0],dict(t="agents.end",total=1)])
sim.rx(9100,[dict(t="sleep")])
sim.rx(9500,[dict(t="turn.error",agentId=RING[0]["id"],message="Tests failed")])
sim.cmd({"at":9800})
check(display_requests()==2 and texts(sim.screen())==["Waiting for Mac"],
      "an alert lights only the Pro, with no display request or agent content while away")
sim.cmd({"at":12500,"touch":[[1,360,290,12500]]})
sim.rx(12600,[dict(t="wake")])
sim.cmd({"at":12800,"touch":[[0,360,290,12800]]})
check(display_requests()==3 and sum(m["t"]=="voice.begin" for m in sim.sent)==1,
      "a touch after an alert wakes the Mac and stays consumed through a quick return")
sim.p.stdin.close()
check(sim.p.wait(timeout=5)==0,"the return replay exits cleanly")

# Muting Chief's speaker still permits one manual question. A lock must discard it just like spoken chat.
sim = Sim("muted-lock")
sim.cmd({"at": 0, "host": True})
sim.rx(300, [FIXTURE[0], dict(t="chief.ready")])
hold_light(600)
press(1500, 360, 356)
begin = next(m for m in sim.sent if m["t"] == "voice.begin")
check(any(m.get("op") == "quiet" for m in sim.sent) and begin.get("agentId") == "@chief" and
      sim.screen()["mic"], "a muted tap records a manual Chief question")
sim.rx(1900, [dict(t="sleep")])
sim.cmd({"at": 2200})
check(not sim.screen()["mic"] and [m.get("uploadId") for m in sim.sent if m["t"] == "voice.abort"] ==
      [begin["uploadId"]], "lock discards the muted question once")
press(2300, 360, 356)
check(display_requests() == 1 and not any(m["t"] == "voice.end" for m in sim.sent),
      "the wake tap cannot submit a locked question")
sim.p.stdin.close()
check(sim.p.wait(timeout=5) == 0, "muted lock replay exits cleanly")

sim=Sim("boot-light")
sim.cmd({"at":0,"host":True})
sim.cmd({"at":0})
def starting():
    return on_light() and not texts(sim.screen()) and not sim.screen()["hits"]
check(starting(),"a cold start shows only the light")
sim.rx(300,FIXTURE[:1])
sim.rx(510,[*FIXTURE[1:],dict(t="needs",total=0,items=[])])
sim.cmd({"at":880})
check(starting(),"no old header while the Mac finishes pairing")
sim.rx(1200,[dict(t="chief.ready")])
sim.cmd({"at":1410})
check(quiet_home() and on_light(),"ready adds voice without changing the screen")
sim.cmd({"at":1480,"host":False})
sim.cmd({"at":1800})
check(on_light() and not texts(sim.screen()),"short cable gaps keep the light")
sim.cmd({"at":16990})
check(starting(),"after the session timeout there is still only a ring")
sim.p.stdin.close()
check(sim.p.wait(timeout=5)==0,"boot light exits cleanly")

sim=Sim("sides")
sim.cmd({"at":0,"host":True})
sim.cmd({"at":0})
sim.rx(300,FIXTURE[:1])
sim.rx(500,[{"t":"chief.ready"}])
sim.cmd({"at":800})
press(850,476,653)
check(quiet_home(),"no invisible shortcuts below Chief")
slide(1000,False)
check("No decisions" in texts(sim.screen()),"an empty swipe always opens Decisions")
slide(1240,True)
check(quiet_home(),"an empty swipe leaves Chief ready")
check(quiet_home() and not any(h["y"]<96 for h in sim.screen()["hits"]),"Home needs no volume icon")
hold_light(1490)
capture("28")
check([m.get("op") for m in sim.sent if m.get("op")=="quiet"]==["quiet"] and quiet_home(),"hold the light to mute once")
hold_light(2390)
check(sum(m.get("op")=="voice" for m in sim.sent)==1 and not any(m["t"]=="voice.begin" for m in sim.sent),
      "holding again restores sound without recording")
sim.rx(3310,[dict(t="chief.focus",id=65,kind="result",name="Atlas",line="Checkout passed all 12 tests.",row="",draft=False,count=0,watched=0,finished=1)])
sim.cmd({"at":3340})
capture("29")
check(on_light() and not texts(sim.screen()),"a watched result changes only the light")
swipe_up(sim,3560)
group = dict(FIXTURE[1]["items"][0],name="Payments",agents=2,agentIds=[a["id"] for a in RING[:2]],panes=2)
sim.rx(3760,[dict(FIXTURE[1],items=[group]),*FIXTURE[2:RING_AT]])
sim.rx(3870,[dict(t="agents.begin"),*RING[:2],dict(t="agents.end",total=2,tab="desk-1")])
sim.rx(3910,[dict(t="turn.started",agentId=RING[0]["id"])])
slide(4200,True)
check("All" in texts(sim.screen()) and "Payments" in texts(sim.screen()) and "Teams" not in texts(sim.screen()),
      "Live offers team names as filters without a second roster")
capture("30")
def tiles():
    return [tuple(h[k] for k in ("x","y","w","h")) for h in sim.screen()["hits"] if h["action"]=="follow"]
check(tiles()==[(24,84,216,198),(252,84,216,198)],"two agents keep the global three columns")
slide(4550,False)
check(quiet_home(),"one swipe returns from a small team too")
sim.p.stdin.close()
check(sim.p.wait(timeout=5)==0,"markers exit cleanly")

# Ten agents with matching name prefixes. Navigate by touch and check what the computer actually receives.
ids = [f"w{i}" for i in range(10)]
agents = [dict(RING[0], id=key, name=f"Checkout migration {i:02d}", host="harness") for i, key in enumerate(ids)]
tab = dict(FIXTURE[1]["items"][0], agents=len(ids), agentIds=ids, panes=len(ids))
rows = [{"id": "u", "agentId": "w2", "ageS": 12, "kind": "card", "act": "", "text": "Continuing"},
        {"id": "a", "agentId": "w3", "ageS": 12, "kind": "pane", "act": "v", "text": "Which target?", "take": True},
        {"id": "b", "agentId": "w8", "ageS": 12, "kind": "card", "act": "vc", "text": "Which version?", "take": True}]
# One visit, two voice messages. Incoming work and updated favourites cannot move the target.
agents = [dict(a,engine="codex" if i%2==0 else "claude") for i,a in enumerate(agents)]
sim = Sim("familiar")
sim.cmd({"at":0,"host":True})
sim.cmd({"at":0})
sim.rx(300,FIXTURE[:1])
sim.rx(400,[{"t":"agents.begin"},*agents,{"t":"agents.end","total":len(ids),"tab":"desk-1"}])
sim.rx(550,[dict(t="turn.started",agentId=k) for k in ids[:-1]]+
       [dict(t="chief.ready"),dict(t="chief.keys",ids=["w9","w4","w8"])])
sim.rx(630,[dict(t="sleep")])
sim.rx(730,[dict(t="wake")])
sim.cmd({"at":800})
slide(900,True)
def keys():
    return [h["id"] for h in sim.screen()["hits"] if h["action"]=="follow"]
order = keys()
check(len(order)==9 and order[:3]==["w9","w4","w8"],"Live keeps familiar agents first after sleep, even when idle")
check(not {"Live","Teams","Hold for details","10"}.intersection(texts(sim.screen())) and
      all(h["action"] in ("follow","layout") for h in sim.screen()["hits"]),"Live is all agents, no navigation or paging buttons")
check(sum(r["kind"] in (3,16) for r in sim.screen()["runs"])>=9,"the nine keys use engine sprites")
capture("20")
for key in keys():
    h=sim.hit("follow",key)
    corner=[r for r in sim.screen()["runs"] if h["x"]+h["w"]-41<=r["x"]<h["x"]+h["w"]-14 and h["y"]+9<=r["y"]<h["y"]+40 and r["w"]<=20]
    check(not corner,"idle agents do not have microphone icons")
check(sim.hit("inbox") is None,"Live omits an empty inbox")
def note_ring(size):
    return any(r["w"]==size and r["h"]==size for r in sim.screen()["runs"])
for i, key in enumerate(["w9","w4"]):
    base=1300+2600*i
    h=sim.hit("follow",key)
    if not h: continue
    sim.tap(base,h)
    sim.cmd({"at":base+200})
    begun=[m for m in sim.sent if m["t"]=="voice.begin"]
    check(begun and begun[-1]["agentId"]==key and keys()==order and note_ring(156),
          "a single tap addresses just that agent without changing screens")
    if not begun: break
    capture("21")
    path=os.path.join(out,"voice-note.png")
    sim.cmd({"png":path})
    with Image.open(path) as still:
        rgb=still.convert("RGB")
        before=rgb.crop((h["x"],h["y"],h["x"]+216,h["y"]+144))
        pixels=lambda pic: getattr(pic,"get_flattened_data",pic.getdata)()
        green=sum(g>r+45 and g>b+10 and g>95 for r,g,b in pixels(before))
    check(green>350 and note_ring(156),"the live voice note replaces the pet with Chief’s green ring")
    check("migration 03" in texts(sim.screen()) and not {"Cancel","Listening","×","↑"}.intersection(texts(sim.screen())),
          "the name stays but there is only one recording symbol")
    check(not any(h["action"]=="chief" and h["y"]==0 for h in sim.screen()["hits"]),"no inactive back button while recording")
    for t in range(base+210,base+900,10): sample(t,2700)
    sim.cmd({"png":path})
    with Image.open(path) as spoken:
        peak=spoken.convert("RGB").crop((h["x"],h["y"],h["x"]+216,h["y"]+144))
        check(sum(a!=b for a,b in zip(pixels(before),pixels(peak)))>800,"the ring moves during speech")
    for t in range(base+900,base+2120,10): sample(t,0)
    check(sum(m["t"]=="voice.end" for m in sim.sent)==i and note_ring(156),"Live never sends at a pause")
    if i: press(base+2130,h["x"]+h["w"]-35,h["y"]+35)
    else: sim.tap(base+2130,h)
    sim.cmd({"at":base+2300})
    check(sum(m["t"]=="voice.end" for m in sim.sent)==i+1 and "Sending" in texts(sim.screen()),"the second tap sends the note once")
    result=dict(t="voice.transcript",agentId=key,uploadId=begun[-1]["uploadId"])
    started=dict(t="turn.started",agentId=key)
    sim.rx(base+2340,[dict(t="chief.keys",ids=["w4","w9"]),*([started,result] if i else [result,started])])
    sim.cmd({"at":base+2440})
    check(keys()==order and "Sent" in texts(sim.screen()),"receipt stays on that key, positions stay put")
    check(not any(r["w"]==r["h"]==14 and r["x"]==h["x"]+h["w"]-34 and r["y"]==h["y"]+20
                  for r in sim.screen()["runs"]), "the receipt has no redundant corner dot")
    capture("22")
check([m["agentId"] for m in sim.sent if m["t"]=="voice.begin"]==["w9","w4"] and
      not any(m["t"]=="agent.open" for m in sim.sent),"no detour to the Mac or automatic mic reopen")
slide(6800,False)
slide(7200,True)
check(keys()[:2]==["w4","w9"],"new order applies next visit")
sim.rx(7470,[dict(t="chief.keys",ids=["w8","w4","w9"])])
sim.cmd({"at":7620})
check(keys()[:3]==["w8","w4","w9"],"a prompt from the keyboard brings its agent to the front of an idle Live grid")
if sim.hit("follow","w4"):
    sim.tap(7800,sim.hit("follow","w4"))
    sim.cmd({"at":8050})
    sim.tap(8060,sim.hit("follow","w9"))
    check(sum(m["t"]=="voice.end" for m in sim.sent)==2,"tapping a different agent cannot send or redirect a note")
    swipe_up(sim,8150)
    sim.cmd({"at":8450})
    check(any(m["t"]=="voice.abort" for m in sim.sent) and not note_ring(156),"cancel direct voice in place")
    sim.tap(8700,sim.hit("follow","w4"))
    sim.cmd({"at":8990})
    h=sim.hit("follow","w4")
    check(h and not sim.hit("chief") and note_ring(156) and "×" not in texts(sim.screen()),
          "the tile is its own recording control")
    if h:
        x,y=h["x"]+70,h["y"]+155
        sim.cmd({"at":9280,"touch":[[1,x,y,9040],[1,x,y-70,9140],[1,x,y-136,9240],[0,x,y-136,9280]]})
    check(sum(m["t"]=="voice.abort" for m in sim.sent)==2,"sliding up on the active tile discards the note")
    h=sim.hit("follow","w4")
    x,y=h["x"]+50,h["y"]+50
    sim.cmd({"at":10180,"touch":[[1,x,y,9500],[0,x,y,10180]]})
    sim.cmd({"at":10500})
    capture("23")
    check("Live" not in texts(sim.screen()) and "Working" not in texts(sim.screen()),"detail never repeats a running clock in a thought bubble")
    check(sim.screen()["stack"][-1].get("agent")=="w4","holding a Live tile still shows detail")
    swipe_up(sim,10800)
    sim.cmd({"at":11050})
    live_rows = [dict(row,agentId="w4") if row["id"]=="b" else row for row in rows]
    sim.rx(11100,[dict(t="needs",total=len(live_rows),items=live_rows)])
    sim.cmd({"at":11350})
    capture("24")
    check(not sim.hit("inbox") and not any("waiting" in t for t in texts(sim.screen())),"questions stay on the keys alone")
    check(texts(sim.screen()).count("?")==2 and not {"Which target?","Which version?","Needs you"}.intersection(texts(sim.screen())),
          "questions have a ? and no preview")
    check([h["action"] for h in sim.screen()["hits"] if h["action"] in ("need","follow")][:2]==["need","need"],
          "both questions come before even the most recent prompt")
    h=sim.hit("need","b")
    check(h is not None,"the question remains tappable")
    if h:
        sim.tap(11500,h)
        sim.cmd({"at":11900})
        capture("25")
        check(on_light() and not texts(sim.screen()) and not sim.screen()["card"]["up"] and
              any(m.get("op")=="news" and m.get("id")=="b" for m in sim.sent),"a ? starts Chief on that question")
        sim.rx(12000,[dict(t="chief.answer",text="Which version?",id=952,target="")])
        hear(12200,952)
        capture("26")
        check(sim.screen()["mic"] and on_light(),"answer the question by voice")
        slide(13400,True)
        capture("27")
        check(keys() and sim.hit("need","a"),"a swipe returns to Live, no old screen")
sim.p.stdin.close()
check(sim.p.wait(timeout=5)==0,"Live exits cleanly")

# Follow the finger, settle on whole rows, keep sideways swipes for leaving the board.
sim=Sim("vertical")
sim.cmd({"at":0,"host":True})
sim.cmd({"at":0})
sim.rx(300,FIXTURE[:1])
many=[dict(agents[i%2],id=f"a{i}",name=f"Worker {i:02d}") for i in range(24)]
sim.rx(400,[dict(t="agents.begin"),*many,dict(t="agents.end",total=len(many),tab="desk-1")])
sim.rx(550,[dict(t="chief.ready"),dict(t="chief.keys",ids=[a["id"] for a in many[:9]])])
sim.cmd({"at":800})
slide(900,True)
initial=keys()
check(len(initial)==9,"first nine keys")
sim.cmd({"at":1360,"touch":[[1,330,550,1280],[1,330,440,1360]]})
capture("31")
sim.cmd({"at":1500,"touch":[[1,330,108,1470],[0,330,108,1500]]})
sim.cmd({"at":1680})
capture("37")
check(len(keys())==9 and keys()[:3]==initial[6:],"a two-row scroll keeps the last row for context")
def vertical(t,start,end):
    sim.cmd({"at":t+160,"touch":[[1,330,start,t],[1,330,(start+end)//2,t+80],[1,330,end,t+140],[0,330,end,t+160]]})
    sim.cmd({"at":t+240})
vertical(1800,110,570)
check(keys()==initial,"scroll back to the first agents")
vertical(2200,560,100)
vertical(2600,560,100)
check(len(keys())==9 and not set(initial).intersection(keys()),"scroll beyond the first nine")
before_team=keys()
groups=[dict(FIXTURE[1]["items"][0],id=f"desk-{k+1}",name=name,agents=3,agentIds=[a["id"] for a in many[k*3:k*3+3]],panes=3)
        for k,name in enumerate(["Payments","Search","Accounts","Infrastructure","Mobile","Devices","Catalog","Billing"])]
sim.rx(2930,[dict(FIXTURE[1],items=groups)])
sim.cmd({"at":3090})
capture("39")
pinned_layout=sim.hit("layout")
full_grid=tiles()
sim.rx(3100,[dict(FIXTURE[1],selected="",items=[])])
sim.cmd({"at":3150})
check(sim.hit("open_tab","desk-1") and keys()==before_team,"a window handover cannot erase working tabs")
sim.rx(3160,[dict(FIXTURE[1],items=groups)])
sim.cmd({"at":3190})
check(sim.hit("open_tab","desk-1") and not sim.hit("open_tab","desk-8"),"the filter strip starts at the first team")
def filters(t):
    sim.cmd({"at":t+160,"touch":[[1,630,45,t],[1,365,45,t+80],[1,120,45,t+140],[0,120,45,t+160]]})
    sim.cmd({"at":t+240})
filters(3200)
capture("40")
check(pinned_layout and sim.hit("layout")==pinned_layout and all(h["x"]>=84 for h in sim.screen()["hits"] if h["action"]=="open_tab"),
      "the layout switch stays fixed while All and the teams slide")
check(not any(h["action"]=="open_tab" and h["arg"]<0 for h in sim.screen()["hits"]),"All scrolls off with the first team")
check(not sim.hit("open_tab","desk-1") and sim.hit("open_tab","desk-6") and keys()==before_team,
      "sliding the strip reveals later teams without moving the grid")
team=sim.hit("open_tab","desk-6")
if team:
    sim.tap(3650,team)
    sim.cmd({"at":3820})
    capture("41")
    check(sim.hit("layout")==pinned_layout,"the layout switch stays in place inside the selected tab")
    check(set(keys())=={"a15","a16","a17"},"one tap filters to this team")
    check(tiles()==full_grid[:3],"three agents use the chosen global size")
    sim.cmd({"at":4000,"touch":[[1,100,45,3850],[1,390,45,3910],[1,660,45,3970],[0,660,45,4000]]})
    press(4060,131,45)
    check(keys()==before_team,"scroll back to All to restore the previous position")
    first=sim.hit("open_tab","desk-1")
    if first: sim.tap(4300,first)
    sim.cmd({"at":4510})
slide(4700,False)
check(quiet_home() and not any(m["t"]=="voice.begin" for m in sim.sent),"one swipe home even from a filtered grid")
slide(5100,True)
check(keys()==["a0","a1","a2"] and sim.hit("open_tab","desk-1"),"returning from Chief reopens the selected team, not All")
sim.rx(5400,[dict(t="needs",total=1,items=[dict(id="qm",agentId="a2",ageS=5,kind="card",act="v",text="Run tests?",take=True)])])
sim.cmd({"at":5540})
capture("38")
slide(5660,False)
def double(t):
    press(t,360,354)
    press(t+160,360,352)
def vertical(t,up):
    a,b=(500,180) if up else (180,500)
    sim.cmd({"at":t+180,"touch":[[1,360,a,t],[1,360,340,t+75],[1,360,b,t+150],[0,360,b,t+180]]})
    sim.cmd({"at":t+230})
capture("45")
check(quiet_home() and not texts(sim.screen()) and not sim.hit("inbox"),"news is just light, no bell or number")
hold_light(6000)
double(6900)
check(sim.hit("need","qm") and "Run tests?" in texts(sim.screen()),"a muted double tap opens Decisions")
capture("42")
slide(7250,True)
sim.rx(7710,[dict(t="needs",total=3,items=[
    dict(id="qm",agentId="a2",ageS=5,kind="card",act="v",text="Run tests?",take=True),
    dict(id="qo",agentId="a3",ageS=20,kind="card",act="",text="Working",take=False),
    dict(id="qn",agentId="a4",ageS=144,kind="card",act="v",text="Include mobile?",take=True)])])
sim.cmd({"at":7840})
double(7980)
capture("43")
check(sim.hit("need","qm") and sim.hit("need","qn") and not sim.hit("need","qo") and not sim.screen()["card"]["up"],
      "muted questions use Decisions, excluding passive updates")
vertical(8300,True)
capture("46")
check("Decisions" in texts(sim.screen()),"scrolling stays within Decisions")
slide(9000,True)
check(quiet_home() and not sim.screen()["card"]["up"],"a sideways swipe leaves the stack")
capture("47")
double(9500)
check(sim.hit("need","qm") and not any(m["t"]=="voice.begin" for m in sim.sent),"silent browsing sends nothing")
slide(9900,True)
hold_light(10200)
press(11100,360,355)
sim.cmd({"at":11550})
check(on_light() and sum(m["t"]=="voice.begin" for m in sim.sent)==1,"one tap on amber still talks to Chief")
for t in (17000,22000,27000): sim.rx(t,[dict(t="ping")])
sim.cmd({"at":31900})
check(quiet_home() and not sim.screen()["mic"] and sum(m["t"]=="voice.abort" for m in sim.sent)==1,
      "twenty quiet seconds after waking returns home without a transcript")
sim.p.stdin.close()
check(sim.p.wait(timeout=5)==0,"vertical scroll exits cleanly")

# The ChatGPT app is host "codex". The Mac sends its list separately from Harness tabs.
sim=Sim("apps")
sim.cmd({"at":0,"host":True})
sim.cmd({"at":0})
sim.rx(300,FIXTURE[:1])
apps=dict(FIXTURE[2],apps=[dict(FIXTURE[2]["apps"][0],name="ChatGPT"),FIXTURE[2]["apps"][1]])
sim.rx(410,[apps, *FIXTURE[RING_AT:],dict(t="chief.ready")])
sim.cmd({"at":800})
slide(900,True)
chat=sim.hit("pick_app","codex")
check(chat and len(keys())==2,"ChatGPT is available beside the current app")
if chat:
    sim.tap(1300,chat)
    sim.cmd({"at":1450})
    check(sum(m["t"]=="app.pick" and m.get("app")=="codex" for m in sim.sent)==1,"selecting ChatGPT requests its threads once")
    check(sim.hit("pick_app","codex") and not keys(),"the filter stays visible without stale keys while ChatGPT loads")
    sim.rx(1520,[dict(apps,shown="codex")])
    sim.rx(1690,[dict(t="agents.begin"),dict(RING[0],id="thread",name="Launch notes",host="codex",engine="codex"),dict(t="agents.end",total=1,tab="",view="machine")])
    sim.cmd({"at":1900})
    capture("50")
    check(keys()==["thread"] and sim.hit("pick_app","claude") and len(sim.screen()["stack"])==1,"ChatGPT opens directly in the grid")
    check(tiles()==[(24,84,216,198)],"one ChatGPT thread fills Live once it arrives")
    press(2050,131,41)
    check(keys()==["thread"] and sim.hit("pick_app","codex"),"All clears an app filter without navigating away")
    sim.tap(2330,sim.hit("pick_app","codex"))
    sim.cmd({"at":2480})
    check(keys()==["thread"] and sum(m["t"]=="app.pick" for m in sim.sent)==1,"reselecting the loaded app is immediate")
    sim.rx(2580,[apps,*FIXTURE[RING_AT:]])
    sim.cmd({"at":2780})
    check(len(keys())==2 and sim.hit("pick_app","claude"),"when the Mac switches away, Live clears a displaced app filter")
    slide(2910,False)
    check(quiet_home(),"one swipe from the app grid returns to Chief")
sim.p.stdin.close()
check(sim.p.wait(timeout=5)==0,"app grid exits cleanly")

sim=Sim("decisions")
sim.cmd({"at":0,"host":True})
sim.cmd({"at":0})
sim.rx(300,FIXTURE[:1])
report=dict(t="chief.live",claude="Weekly",codex="5-hour",claudeLeft=73,codexLeft=42,
            claudeReset="Tue 22:00",codexReset="Sun 21:00",merged=6,failing=0,pending=0,coverage="6 PRs checked")
sim.rx(410,[*FIXTURE[RING_AT:],dict(t="chief.ready"),report])
sim.cmd({"at":800})
slide(900,False)
check("No decisions" in texts(sim.screen()),"a clear desk still has Decisions")
capture("63")
decisions=[dict(id="pay",agentId=RING[0]["id"],ageS=9,kind="card",act="v",name="Atlas",text="Ship checkout?",take=True),
           dict(id="beta",agentId=RING[1]["id"],ageS=6,kind="card",act="v",name="Beta",text="Start review?",take=True)]
sim.rx(1300,[dict(t="needs",total=2,items=decisions)])
sim.cmd({"at":1500})
sim.cmd({"at":1880})
capture("56")
check({"Decisions","Atlas","Beta","Ship checkout?","Start review?"}.issubset(texts(sim.screen()))
      and not {"Review","Listen","Today","Read","2 decisions waiting","73% left","6 PRs merged"}.intersection(texts(sim.screen())),
      "two decisions show both questions and their owners without a dashboard")
check(len([r for r in sim.screen()["runs"] if r["w"]==r["h"]==84])==2,"a small Chief ring for each decision")
check(not any(m.get("op")=="live" for m in sim.sent),"decisions never trigger an account refresh")
second=sim.hit("need","beta")
check(second and second["w"]>=640,"the whole second row can start a conversation")
if second:
    sy=second["y"]+second["h"]//2
    sim.cmd({"at":2000,"touch":[[1,655,sy,2000]]})
    sim.rx(2040,[dict(t="needs",total=2,items=decisions[::-1])])
    sim.cmd({"at":2100,"touch":[[0,655,sy,2100]]})
    sim.cmd({"at":2350})
    capture("57")
    check(on_light() and not texts(sim.screen()) and any(m.get("op")=="news" and m.get("id")=="beta" for m in sim.sent),
          "selection goes to Chief by the touched ID even if the queue changes")
    sim.rx(2500,[dict(t="chief.answer",id=970,text="Beta asks, Start review?",target="",remaining=2)])
    hear(2650,970)
    check(sim.screen()["mic"] and on_light() and not texts(sim.screen()),"the spoken decision opens the reply window")
sim.p.stdin.close()
check(sim.p.wait(timeout=5)==0,"Decisions exits cleanly")

sim=Sim("many-decisions")
sim.cmd({"at":0,"host":True})
sim.cmd({"at":0})
sim.rx(300,FIXTURE[:1])
queue=[dict(decisions[0],id=f"d{i}",name=f"Studio {i}",text=f"Start build {i}?") for i in range(7)]
queue[0].update(name="Checkout",text="Should the team wait until the last test passes before starting the next build?")
queue[1].update(name="Mobile",text="Keep the smaller button?")
queue[2].update(name="Search",text="Try the new ranking?")
sim.rx(410,[*FIXTURE[RING_AT:],dict(t="chief.ready"),dict(t="needs",total=7,items=queue)])
sim.cmd({"at":800})
slide(900,False)
capture("51")
check(sim.hit("need","d0") and sim.hit("need","d2"),"first three decisions fit")
check("1–3 of 7" in texts(sim.screen()),"the first screen accounts for all seven decisions")
seen=set()
for t,position in [(1300,"3–5 of 7"),(1700,"5–7 of 7"),(2100,"5–7 of 7")]:
    seen.update(i for i in range(7) if sim.hit("need",f"d{i}"))
    vertical(t,True)
    check(position in texts(sim.screen()),"scroll position "+position)
check(seen==set(range(7)),"all seven distinct decisions reachable")
capture("52")
check(sim.hit("need","d6") and not sim.hit("need","d0") and not any(m.get("op")=="news" for m in sim.sent),
      "scroll to the last decision without speaking")
sim.rx(2500,[dict(t="needs",total=1,items=decisions[:1])])
sim.cmd({"at":2750})
capture("53")
check(sim.hit("need","pay") and not any(" of 7" in line for line in texts(sim.screen())),
      "a shorter list immediately removes the old count and shows the remaining decision")
sim.rx(2900,[dict(t="needs",total=0,items=[])])
sim.cmd({"at":3180})
check("No decisions" in texts(sim.screen()),"resolving the last decision preserves the page")
slide(3250,True)
check(quiet_home(),"swiping left from an empty page always returns to Chief")
sim.p.stdin.close()
check(sim.p.wait(timeout=5)==0,"longer decision list exits cleanly")

sim=Sim("ranked")
sim.cmd({"at":0,"host":True})
sim.cmd({"at":0})
sim.rx(300,FIXTURE[:1])
sim.rx(400,[dict(t="agents.begin"),*many,dict(t="agents.end",total=len(many),tab="desk-1"),dict(FIXTURE[1],items=groups)])
sim.rx(550,[dict(t="chief.ready"),dict(t="chief.keys",ids=[a["id"] for a in reversed(many)])])
sim.cmd({"at":800})
slide(900,True)
check(keys()[0]=="a23","rank more than nine conversations")
team=sim.hit("open_tab","desk-1")
if team: sim.tap(1300,team)
sim.cmd({"at":1600})
check(keys()==["a2","a1","a0"],"filtered tabs use actual personal order even outside the first nine")
sim.rx(1680,[dict(t="needs",total=1,items=[dict(decisions[0],agentId="a0")])])
sim.cmd({"at":1840})
check(sim.hit("need","pay") and sim.hit("need","pay")["x"]==24,"questions also come first inside a tab")
sim.rx(1990,[dict(t="needs",total=0,items=[])])
sim.cmd({"at":2200})
check(keys()==["a2","a1","a0"],"removing a question restores personal order")
sim.p.stdin.close()
check(sim.p.wait(timeout=5)==0,"ranked tabs exit cleanly")

sim=Sim("voice-note")
sim.cmd({"at":0,"host":True})
sim.cmd({"at":0})
sim.rx(300,FIXTURE[:1])
sim.rx(400,[dict(t="agents.begin"),*many,dict(t="agents.end",total=len(many),tab="desk-1"),dict(FIXTURE[1],items=groups)])
sim.rx(550,[dict(t="chief.ready"),dict(t="chief.keys",ids=[a["id"] for a in many[:9]])])
sim.cmd({"at":800})
slide(900,True)
def resize(t,n):
    h=sim.hit("layout")
    check(h and h["x"]<sim.hit("open_tab")["x"],"layout icon before All")
    if h: sim.tap(t,h)
    sim.cmd({"at":t+185})
    check(len(keys())==n*n and len(set(keys()))==n*n,f"Live switches to {n} by {n}")
resize(1300,2)
capture("58")
two=tiles()
press(1600,235,44)
check(tiles()==two[:3],"a team inherits two columns")
press(1830,130,44)
check(tiles()==two,"All keeps the same two columns as the team")
vertical_start=keys()[0]

resize(2190,1)
capture("59")
check(keys()[0]==vertical_start,"the same agent remains visible")
sim.cmd({"at":2600,"touch":[[1,330,550,2380],[1,330,322,2460],[0,330,180,2600]]})
sim.cmd({"at":2750})
check(keys()==["a1"],"one by one advances one agent per swipe")
resize(2910,3)
check("a1" in keys(),"the current agent is still on the grid after resizing")
resize(3210,2)
h=sim.hit("follow",keys()[0])
if h: sim.tap(3510,h)
sim.cmd({"at":3740})
for t in (8000,13000,18000,23000): sim.rx(t,[dict(t="ping")])
sim.cmd({"at":24900})
check(sim.screen()["mic"] and note_ring(216),"a Live note waits beyond the Chief silence window")
for t in range(25000,25500,10): sample(t,2700)
for t in range(25500,27800,10): sample(t,0)
check(sim.screen()["mic"] and not any(m["t"] in ("voice.end","voice.abort") for m in sim.sent),
      "a pause never sends or cancels the voice note")
capture("60")
if h: sim.tap(27900,h)
sim.cmd({"at":28100})
check(sum(m["t"]=="voice.end" for m in sim.sent)==1,"a second tap sends even after a long pause")
sim.p.stdin.close()
check(sim.p.wait(timeout=5)==0,"Live layout and notes exit cleanly")

sim=Sim("hear-news")
sim.cmd({"at":0,"host":True})
sim.cmd({"at":0})
sim.rx(300,FIXTURE[:1])
sim.rx(440,[dict(t="chief.ready"),focus(90)])
sim.cmd({"at":660})
double(800)
check(on_light() and not texts(sim.screen()) and voice_count()==0 and
      [m.get("op") for m in sim.sent].count("news")==1,"an idle double tap asks Chief to speak once")
sim.rx(1200,[dict(t="chief.answer",id=970,text="Atlas found a failing check.",target="")])
hear(1340,970)
check(sim.screen()["mic"] and on_light() and not texts(sim.screen()),"news ends in hands-free listening")
sim.p.stdin.close()
check(sim.p.wait(timeout=5)==0,"the spoken news replay exits cleanly")

# A horizontal swipe is navigation even while an automatic follow-up owns the microphone.
for left in (False,True):
    sim=Sim("leave-window-"+str(left))
    sim.cmd({"at":0,"host":True})
    sim.cmd({"at":0})
    sim.rx(300,FIXTURE[:1])
    sim.rx(440,[*FIXTURE[RING_AT:],dict(t="chief.ready"),focus(91),dict(t="chief.cue",id=980)])
    sim.cmd({"at":660})
    hear(700,980)
    check(sim.screen()["mic"] and not texts(sim.screen()),"alert left a silent mic window")
    slide(1800,left)
    check((keys() if left else "Decisions" in texts(sim.screen())) and not sim.screen()["mic"],
          "one sideways swipe leaves a listening Chief")
    check(sum(m["t"]=="voice.abort" for m in sim.sent)==1 and not any(m["t"]=="voice.end" for m in sim.sent),
          "swiping discards the mic and never sends its audio")
    slide(2300,not left)
    sim.cmd({"at":3000})
    check(quiet_home() and not sim.screen()["mic"] and voice_count()==1,"swiping home never reopens the discarded turn")
    sim.p.stdin.close()
    check(sim.p.wait(timeout=5)==0,"window swipe exits cleanly")

sim=Sim("results")
sim.cmd({"at":0,"host":True})
sim.cmd({"at":0})
sim.rx(300,FIXTURE[:1])
sim.rx(400,[{"t":"agents.begin"},*agents,{"t":"agents.end","total":len(ids),"tab":"desk-1"}])
sim.rx(500,[dict(t="chief.ready"),dict(t="chief.keys",ids=["w9"]),dict(t="turn.started",agentId="w9")])
sim.rx(780,[dict(t="turn.done",agentId="w9"),dict(t="summary",agentId="w9",text="Tests passed.",recap="All 12 checkout tests passed.")])
sim.cmd({"at":1000})
slide(1200,True)
h=sim.hit("follow","w9")
if h:
    x,y=h["x"]+60,h["y"]+60
    sim.cmd({"at":2260,"touch":[[1,x,y,1600],[0,x,y,2260]]})
    sim.cmd({"at":2600})
    capture("32")
    sim.rx(2700,[dict(t="needs",total=1,items=[dict(id="away",agentId="w4",name="Different agent",ageS=1,kind="card",act="v",text="Wait?",take=True)])])
    sim.cmd({"at":5500})   # past the old notification takeover delay
    check(all(h["action"]=="follow" for h in sim.screen()["hits"]) and sim.hit("follow","w9")
          and not {"Live","Waiting","Wait?","Different agent"}.intersection(texts(sim.screen())),
          "focused agent stays clear of the old shortcut, band, asks and other workers")
    capture("62")
    press(6100,360,349)
    sim.cmd({"at":6330})
    check(sim.screen()["mic"] and note_ring(366),"tap the focused worker for a voice note")
    swipe_up(sim,6530)
    sim.cmd({"at":6880})
    check(not sim.screen()["mic"],"swipe up cancels the focused note")
    slide(7000,False)
    check("w9" in keys(),"swipe back to the same grid")
sim.p.stdin.close()
check(sim.p.wait(timeout=5)==0,"results exit cleanly")

# The library spans machines. A full roster bounds the keys, never the route back to a waiting agent.
for total, working in ((172, 25), (100, 100), (165, 165)):
    sim = Sim(f"library-{total}")
    sim.cmd({"at": 0, "host": True})
    sim.cmd({"at": 0})
    welcome = dict(FIXTURE[0], features=FIXTURE[0]["features"] + ["player", "player.library"])
    sim.rx(300,[welcome,dict(t="chief.ready"),FIXTURE[1]])
    sim.cmd({"at": 1000})
    active = {i * (total - 1) // (working - 1) for i in range(working)}
    library = [dict(id=f"w{i}", name=f"Task {i}", engine="codex", machineId=f"m{i % 4}",
                    status="working" if i in active else "idle", ageSeconds=40 + 17 * i) for i in range(total)]
    t = 1000
    for page in range((total + 5) // 6):
        ask = next(m for m in reversed(sim.sent) if m["t"] == "player.library.get")
        start = min(ask["offset"], total - 6)
        check(start == min(page * 6, total - 6), "the host clamps the final library page")
        t += 20
        sim.rx(t, [dict(t="player.library", request=ask["request"], offset=start, total=total,
                        machines=4, rows=library[start:start + 6])])
    t += 500
    sim.cmd({"at": t})
    slide(t,True)
    seen = set()
    for page in range(35):
        t+=400
        current={h["id"] for h in sim.screen()["hits"] if h["action"]=="follow"}
        check(0<len(current)<=9 and not sim.hit("pages"),"Live uses a fixed grid and vertical scrolling")
        if current <= seen: break
        seen |= current
        vertical(t,True)
    check(len(seen)==min(total,100) and len(seen & {library[i]["id"] for i in active})==min(working,100),
          "swiping exposes the full bounded roster, including idle workers")
    if working>100:
        other=next(row for row in reversed(library) if row["id"] not in seen)
        request=dict(id="off",agentId=other["id"],name=other["name"],engine="codex",ageS=44,kind="card",
                     act="v",take=True,ring=True,text="Which route?")
        sim.rx(t+420,[dict(t="needs",items=[request],total=1)])
        slide(t+750,False)
        slide(t+1150,False)
        h=sim.hit("need","off")
        check(h is not None,"an off-roster question is still in Decisions")
        if h: sim.tap(t+1500,h)
        sim.cmd({"at":t+1830})
        check(on_light() and any(m.get("op")=="news" and m.get("id")=="off" for m in sim.sent),
              "Chief handles the original question outside the roster")
    sim.p.stdin.close()
    check(sim.p.wait(timeout=5) == 0, "the library replay exits cleanly")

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
print("test_pro_sim: hello, idle tick, pick, screen, png, talk, playback, desk, library and faults ok")
PY

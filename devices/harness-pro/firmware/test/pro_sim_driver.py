"""Drives the Pro sim (pro_sim.c) over its JSON lines: the computer's end of the cable and the person's finger. The walk
(test_pro_sim.sh) and the soak (soak_pro_sim.py) use it."""
import base64
import json
import os
import select
import struct
import subprocess
import sys

failures = []


def check(ok, what):
    if not ok:
        failures.append(what)
        print(f"{os.environ.get('PRO_SIM_TEST', 'test_pro_sim')}: FAIL {what}", file=sys.stderr)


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
    bin = out = None   # the built sim, and where what it says on stderr goes

    def __init__(self, name, *args):
        self.stderr = os.path.join(self.out, name + ".stderr")
        with open(self.stderr, "wb") as err:
            self.p = subprocess.Popen([self.bin, *args], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=err)
        self.buf = b""
        self.seq = 0
        self.sent = []   # the JSON messages the Pro wrote, in order
        self.sounds = []   # and what it wrote that is no JSON: sound
        self.drawn = None   # the screen the last answer that drew carried

    def line(self):
        while b"\n" not in self.buf:
            ready, _, _ = select.select([self.p.stdout], [], [], 60)   # the answer bound: a busy machine is slow, a hung sim says nothing
            if not ready:
                self.p.kill()
                sys.exit("no answer within a minute")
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
                else:
                    self.sounds.append(raw[6:6 + n])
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

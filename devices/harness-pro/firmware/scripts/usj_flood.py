#!/usr/bin/env python3
"""Bench tool for #4851: flood a Pro's USB-Serial-JTAG link with valid frames until it resets.

The Pro's LP-watchdog resets come with core 0 faulting on the USB-Serial-JTAG block (0x500d2000) inside its RX
interrupt while the host is sending. This sends what the daemon sends after a reopen (welcome, swarms with members,
the agents roster), over and over at full USB speed, with the selected tab changing so every round redraws. It
drains and decodes the Pro's own frames meanwhile, so the Pro never blocks on a full TX ring, and it stops when the
Pro's log uptime runs backwards (it restarted), printing that boot's reset reason and crumbs. A boot already under way
when the flood starts (a flash's own) is no restart.

The daemon holds the port: stop it first, and start it again after.

  usj_flood.py /dev/cu.usbmodemXXXX [--minutes 15] [--kbps 20]

It also counts lost bytes (#5191): the Pro logs its received bytes once a minute (`isr_rx`), and the flood pauses just
before each of those lines, so each minute's bytes sent and received must be equal. It waits up to 75 s for the first
such line; --minutes starts after it. --kbps slows the flood to where a Pro that resets at full speed lives long enough
to be counted.

Exit 0: no reset within the time. Exit 1: the Pro reset (its lines are printed). Exit 2: the port failed, or no alive line came.
Counts only: the printed lines are the Pro's boot and crash crumbs, with any MAC address masked.
"""
import argparse
import json
import os
import re
import select
import sys
import termios
import time

MAGIC = b"\xa5\x48"
VERSION = 1
T_JSON, T_LOG = 0x01, 0x04


def crc16(data: bytes) -> int:
    # CRC-16/CCITT-FALSE, as cable_frame.c's host build.
    crc = 0xFFFF
    for b in data:
        crc ^= b << 8
        for _ in range(8):
            crc = ((crc << 1) ^ 0x1021) & 0xFFFF if crc & 0x8000 else (crc << 1) & 0xFFFF
    return crc


def frame(obj: dict) -> bytes:
    payload = json.dumps(obj, separators=(",", ":")).encode()
    body = bytes([VERSION, T_JSON, len(payload) & 0xFF, len(payload) >> 8]) + payload
    c = crc16(body)
    return MAGIC + body + bytes([c & 0xFF, c >> 8])


def roster(round_no: int) -> bytes:
    """One round: a dozen tabs, each with members, then a 17-agent roster; the selection moves every round."""
    agents = [{"id": f"a{i}", "name": f"agent-{i:02d}", "engine": "claude" if i % 2 else "codex", "machine": "Bench"}
              for i in range(17)]
    tabs = []
    for t in range(12):
        ids = [a["id"] for a in agents[t % 5: t % 5 + 6]]
        tabs.append({"id": f"s{t}", "name": f"tab {t}", "agents": len(ids), "panes": len(ids), "agentIds": ids,
                     "members": [{"id": i, "name": f"agent {i}", "engine": "claude", "machine": "Bench"} for i in ids]})
    out = [frame({"t": "swarms", "selected": f"s{round_no % 12}", "items": tabs}), frame({"t": "agents.begin"})]
    out += [frame({"t": "agent", **a}) for a in agents]
    out.append(frame({"t": "agents.end"}))
    out.append(frame({"t": "turn.activity", "agentId": f"a{round_no % 17}", "text": "Working", "action": "Reading",
                      "step": f"Read · file{round_no % 97}.c", "elapsedSeconds": round_no % 600}))
    return b"".join(out)


class Reader:
    """Decodes the Pro's frames; keeps LOG lines."""

    def __init__(self):
        self.buf = bytearray()

    def feed(self, data: bytes):
        self.buf += data
        lines = []
        while True:
            i = self.buf.find(MAGIC)
            if i < 0:
                del self.buf[:-1]
                return lines
            del self.buf[:i]
            if len(self.buf) < 8:
                return lines
            n = self.buf[4] | self.buf[5] << 8
            if n > 8192:
                del self.buf[:2]
                continue
            if len(self.buf) < 8 + n:
                return lines
            body, got = bytes(self.buf[2:6 + n]), self.buf[6 + n] | self.buf[7 + n] << 8
            if crc16(body) == got:
                if body[1] == T_LOG:
                    lines.append(body[4:].decode("utf-8", "replace").rstrip())
                del self.buf[:8 + n]
            else:
                del self.buf[:2]


class Restart:
    """A line well below the highest log uptime seen starts a new boot: the Pro restarted. A boot already under way
    when the flood starts counts up from its own start and trips nothing."""

    def __init__(self):
        self.up_max = 0

    def seen(self, line: str) -> bool:
        m = re.match(r"[IWE] \((\d+)\)", line)
        if not m:
            return False
        up = int(m.group(1))
        if up + 2000 < self.up_max:
            return True
        self.up_max = max(self.up_max, up)
        return False


class Lost:
    """Bytes sent that the Pro never received, from its once-a-minute `alive` line. `hold` is true while the flood must
    be quiet: until the first line, then from just before each next one."""
    EVERY, QUIET, LATE, FIRST = 60.0, 3.0, 10.0, 75.0

    def __init__(self):
        self.at = self.sent = self.isr = None
        self.total = self.minutes = 0

    def hold(self, now: float) -> bool:
        return self.at is None or self.EVERY - self.QUIET <= now - self.at < self.EVERY + self.LATE

    def line(self, line: str, sent: int, now: float, settled: bool):
        """The bytes lost since the last alive line, or None when they cannot be known. `settled`: every byte sent has
        had time to arrive. A line without it starts the count again."""
        m = re.search(r"\balive up=.*\bisr_rx=(\d+)", line)
        if not m:
            return None
        isr, lost = int(m.group(1)), None
        if settled and self.sent is not None:
            lost = sent - self.sent - ((isr - self.isr) & 0xFFFFFFFF)   # the Pro's count is 32 bits
            if lost < -0x80000000:
                lost += 1 << 32   # more received than sent
            self.total += lost
            self.minutes += 1
        self.at, self.isr, self.sent = now, isr, sent if settled else None
        return lost


class Rate:
    """What --kbps still allows. Time spent quiet earns nothing, so a pause is never followed by a burst."""
    BURST = 4096

    def __init__(self, kbps: float):
        self.per_s, self.left, self.at = kbps * 1024, 0.0, None

    def allowed(self, now: float, quiet: bool) -> int:
        if not self.per_s:
            return self.BURST
        if self.at is not None and not quiet:
            self.left = min(self.BURST, self.left + (now - self.at) * self.per_s)
        self.at = now
        return int(self.left)


def mask(line: str) -> str:
    return re.sub(r"\b([0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}\b", "<mac>", line)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("port")
    ap.add_argument("--minutes", type=float, default=15.0)
    ap.add_argument("--kbps", type=float, default=0.0, help="at most this many KB a second (default: full speed)")
    args = ap.parse_args()
    try:
        fd = os.open(args.port, os.O_RDWR | os.O_NOCTTY | os.O_NONBLOCK)
        attrs = termios.tcgetattr(fd)
        attrs[0] = attrs[1] = attrs[3] = 0          # raw: no input, output or local processing
        attrs[2] = termios.CS8 | termios.CREAD | termios.CLOCAL
        termios.tcsetattr(fd, termios.TCSANOW, attrs)
    except OSError as e:
        print(f"port: {e.strerror}", file=sys.stderr)
        return 2
    reader, sent, rounds = Reader(), 0, 0
    start = wrote = time.monotonic()
    begun, lost, rate = None, Lost(), Rate(args.kbps)
    welcome = frame({"t": "welcome", "machine": {"id": "bench", "name": "Bench"}, "features": []})
    pending = welcome
    booted = None
    restart = Restart()
    last_report = start
    while True:
        now = time.monotonic()
        if begun is None and lost.at is not None:
            begun = now
            print(f"{now - start:7.1f}s the flood begins")
        if now - (begun or start) >= (args.minutes * 60 if begun else Lost.FIRST):
            break
        quiet = lost.hold(now)
        if not pending:
            if not quiet:
                rounds += 1
                pending = roster(rounds)
            elif begun is None and now - wrote >= 5:   # the Pro ends a session that is quiet for 15 s
                pending = welcome
        room = rate.allowed(now, quiet and not pending) if begun else Rate.BURST
        r, w, _ = select.select([fd], [fd] if pending and room else [], [], 0.01 if pending else 0.2)
        if r:
            try:
                data = os.read(fd, 65536)
            except OSError as e:
                print(f"{time.monotonic() - start:7.1f}s port closed ({e.strerror}): the Pro dropped off USB")
                booted = booted or []
                break
            for line in reader.feed(data):
                if booted is None and restart.seen(line):
                    booted = []
                    print(f"{time.monotonic() - (begun or start):7.1f}s into the flood, a new boot")
                now = time.monotonic()
                gone = lost.line(line, sent, now, not pending and now - wrote >= 1) if booted is None else None
                if gone is not None:
                    print(f"{now - start:7.1f}s lost {gone} B this minute")
                if booted is not None:
                    booted.append(mask(line))
                    if len(booted) >= 12:
                        break
            if booted and len(booted) >= 12:
                break
        if w and pending:
            try:
                k = os.write(fd, pending[:room])
                pending, sent, wrote = pending[k:], sent + k, time.monotonic()
                rate.left -= k
            except BlockingIOError:
                pass
            except OSError as e:
                print(f"{time.monotonic() - start:7.1f}s write failed ({e.strerror}): the Pro dropped off USB")
                booted = booted or []
                break
        now = time.monotonic()
        if now - last_report >= 30:
            print(f"{now - start:7.1f}s sent {sent / 1024:,.0f} KB in {rounds} rounds ({sent / 1024 / (now - start):,.0f} KB/s)")
            last_report = now
    os.close(fd)
    took = time.monotonic() - start
    print(f"{took:7.1f}s total: sent {sent / 1024:,.0f} KB in {rounds} rounds")
    print(f"lost {lost.total} B over {lost.minutes} counted minutes")
    if booted is not None:
        print("the Pro restarted:")
        for line in booted:
            print("  " + line)
        return 1
    if begun is None:
        print("no alive line came, so nothing was flooded", file=sys.stderr)
        return 2
    print("no reset")
    return 0


if __name__ == "__main__":
    sys.exit(main())

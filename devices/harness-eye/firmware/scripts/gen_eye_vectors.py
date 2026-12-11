#!/usr/bin/env python3
"""Generate the Harness Eye's cable vocabulary vectors.

    devices/harness-eye/firmware/scripts/gen_eye_vectors.py          # writes test/vectors/eye_wire.txt
    devices/harness-eye/firmware/scripts/gen_eye_vectors.py --check  # fails if the file on disk differs

Written from the spec's message table (docs/plans/2026-12-11-eye-firmware-design.md and the host spec on #5157) and
from nothing in main/core/eye_wire.c: the firmware's reader and writer (test/test_eye_wire.c) and M2's eyeWire spec
each assert against this file, so a misreading the two share shows up as a disagreement with it.

Format, tab-separated, `#` comments and blank lines ignored:

    read   <name>  <json>  <expected>
    write  <name>  <json>

`read`: a host message and what the Eye takes from it, as compact JSON in a fixed key order per message, or `-` when
the Eye drops it. `write`: the exact bytes the Eye writes for the named case (test/test_eye_wire.c holds each case's
arguments).
"""

import argparse
import json
import pathlib
import sys

ASK = "9f86d081884c7d659a2feaa0c55ad015"   # 32 lower-case hex, as the host draws them
OTHER_ASK = "0d1e2f3a4b5c6d7e8f90a1b2c3d4e5f6"
SHA = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"   # sha256("abc"), any 64 lower-case hex

NAME_MAX = 64   # bytes with the NUL: a name keeps at most 63
TEXT_MAX = 60   # characters of a show text
GUARD_DEPTH = 12   # the dial's cable_json_guard refuses JSON nested deeper than this
MARKS = "✓✗"   # ✓ ✗


def compact(obj) -> str:
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":"))


def cut_name(name: str) -> str:
    """At most 63 bytes, never ending inside a character."""
    raw = name.encode()
    n = min(len(raw), NAME_MAX - 1)
    while True:
        try:
            return raw[:n].decode()
        except UnicodeDecodeError:
            n -= 1


def clean_text(text: str) -> str:
    """Printable ASCII, ✓ and ✗ kept; any other character drawn as `?`; at most 60 characters."""
    return "".join(c if " " <= c <= "~" or c in MARKS else "?" for c in text[:TEXT_MAX])


# What the Eye takes from each message, in a fixed key order.
def welcome():
    return {"t": "welcome"}


def ping():
    return {"t": "ping"}


def look(ask, agent, lab, engine, listen=False, secs=0):
    return {"t": "eye.look", "ask": ask, "agent": cut_name(agent), "lab": cut_name(lab), "engine": cut_name(engine),
            "listen": listen, "secs": secs if listen else 0}


def close(ask):
    return {"t": "eye.close", "ask": ask}


def queue(agent):
    return {"t": "eye.queue", "agent": cut_name(agent)}


def show(agent, text):
    return {"t": "eye.show", "agent": cut_name(agent), "text": clean_text(text)}


def look_msg(**over):
    m = {"t": "eye.look", "ask": ASK, "agent": "Builder08", "lab": "Anthropic", "engine": "Claude Code", "kind": "look"}
    m.update(over)
    return {k: v for k, v in m.items() if v is not None}


def listen_msg(secs, **over):
    return look_msg(kind="listen", secs=secs, **over)


B08 = ("Builder08", "Anthropic", "Claude Code")
# 70 bytes of Vietnamese whose 64th byte falls inside "ứ" (3 bytes): the cut must step back to the boundary before it.
VIET = "Trợ lý kiểm thử phần cứng Nguyễn ở Hà Nội thứ hai."


def read_cases():
    """(name, message as JSON text, expected fields or None when dropped)."""
    deep = '{"t":"ping","x":' + "[" * GUARD_DEPTH + "1" + "]" * GUARD_DEPTH + "}"
    j = compact
    return [
        # Every host message, valid.
        ("welcome", j({"t": "welcome", "proto": 1}), welcome()),
        ("ping", j({"t": "ping"}), ping()),
        ("look", j(look_msg()), look(ASK, *B08)),
        ("listen_5", j(listen_msg(5)), look(ASK, *B08, listen=True, secs=5)),
        ("close_cancelled", j({"t": "eye.close", "ask": ASK, "why": "cancelled"}), close(ASK)),
        ("close_timeout", j({"t": "eye.close", "ask": OTHER_ASK, "why": "timeout"}), close(OTHER_ASK)),
        ("queue_one", j({"t": "eye.queue", "next": [{"agent": "Builder09", "lab": "OpenAI"}]}), queue("Builder09")),
        ("show", j({"t": "eye.show", "agent": "Builder08", "text": "Beep heard"}), show("Builder08", "Beep heard")),
        # secs is 1-30 on a listen, a whole number, else the message is dropped.
        ("look_listen_1", j(listen_msg(1)), look(ASK, *B08, listen=True, secs=1)),
        ("look_listen_30", j(listen_msg(30)), look(ASK, *B08, listen=True, secs=30)),
        ("look_secs_0", j(listen_msg(0)), None),
        ("look_secs_31", j(listen_msg(31)), None),
        ("look_secs_half", j(listen_msg(2.5)), None),
        ("look_secs_text", j(listen_msg("5")), None),
        ("look_listen_no_secs", j(look_msg(kind="listen")), None),
        # ask is 32 lower-case hex characters.
        ("look_ask_short", j(look_msg(ask=ASK[:31])), None),
        ("look_ask_upper", j(look_msg(ask=ASK.upper())), None),
        ("look_ask_nonhex", j(look_msg(ask=ASK[:31] + "g")), None),
        # Strict types and values; the screen must name the asker and its lab while it captures.
        ("look_kind_other", j(look_msg(kind="peek")), None),
        ("look_agent_empty", j(look_msg(agent="")), None),
        ("look_lab_empty", j(look_msg(lab="")), None),
        ("look_agent_number", j(look_msg(agent=8)), None),
        ("look_no_engine", j(look_msg(engine=None)), None),
        ("close_why_other", j({"t": "eye.close", "ask": ASK, "why": "denied"}), None),
        ("welcome_proto_2", j({"t": "welcome", "proto": 2}), None),
        ("welcome_no_proto", j({"t": "welcome"}), None),
        ("unknown_t", j({"t": "eye.ask", "ask": ASK}), None),
        ("state_from_host", j({"t": "eye.state", "lens": "clear", "aimed": True, "on": True}), None),
        ("no_t", j({"ask": ASK}), None),
        ("t_number", j({"t": 1}), None),
        ("not_object", j(["t", "ping"]), None),
        ("not_json", '{"t":"ping",}', None),
        ("deep_nesting", deep, None),
        ("queue_not_array", j({"t": "eye.queue", "next": {"agent": "Builder09", "lab": "OpenAI"}}), None),
        ("queue_first_no_agent", j({"t": "eye.queue", "next": [{"lab": "OpenAI"}]}), None),
        ("show_text_number", j({"t": "eye.show", "agent": "Builder08", "text": 7}), None),
        # No message has an "on" field: one made up is ignored.
        ("look_with_on_true", j(look_msg(on=True)), look(ASK, *B08)),
        ("show_with_on", j({"t": "eye.show", "agent": "Builder08", "text": "✓ Pass", "on": True}),
         show("Builder08", "✓ Pass")),
        # The pill shows the first waiting agent, or none.
        ("queue_empty", j({"t": "eye.queue", "next": []}), queue("")),
        ("queue_two", j({"t": "eye.queue", "next": [{"agent": "Builder09", "lab": "OpenAI"},
                                                    {"agent": "Builder08", "lab": "Anthropic"}]}), queue("Builder09")),
        # Show text: cut at 60 characters, anything but printable ASCII, ✓ and ✗ drawn as `?`.
        ("show_text_61", j({"t": "eye.show", "agent": "Builder08", "text": "0123456789" * 6 + "X"}),
         show("Builder08", "0123456789" * 6)),
        ("show_text_61_marks", j({"t": "eye.show", "agent": "Builder08", "text": "✓" * 61}),
         show("Builder08", "✓" * 61)),
        ("show_text_emoji", j({"t": "eye.show", "agent": "Builder08", "text": "Pass \U0001F44D ok \U0001F389é"}),
         show("Builder08", "Pass \U0001F44D ok \U0001F389é")),
        ("show_text_marks", j({"t": "eye.show", "agent": "Builder08", "text": "✓ Beep heard, ✗ no light"}),
         show("Builder08", "✓ Beep heard, ✗ no light")),
        ("show_text_control", j({"t": "eye.show", "agent": "Builder08", "text": "a\tb\nc"}), show("Builder08", "a\tb\nc")),
        # Names: at most 63 bytes, cut at a character boundary.
        ("name_cut_utf8", j(look_msg(agent=VIET)), look(ASK, VIET, "Anthropic", "Claude Code")),
    ]


def write_cases():
    """(name, the exact message the Eye writes): fields in the spec's order, no spaces."""
    hello = {"t": "hello", "product": "eye", "fw": "0.1.0", "proto": 1, "caps": ["look", "listen", "show"],
             "boot": 3735928559}
    cases = [
        ("hello", hello),
        ("pong", {"t": "pong"}),
        ("state_unknown_false_true", {"t": "eye.state", "lens": "unknown", "aimed": False, "on": True}),
        ("state_covered", {"t": "eye.state", "lens": "covered", "aimed": True, "on": True}),
        ("state_clear_off", {"t": "eye.state", "lens": "clear", "aimed": True, "on": False}),
    ]
    cases += [(f"fail_{why}", {"t": "eye.fail", "ask": ASK, "why": why})
              for why in ("dark", "covered", "off", "busy", "frame")]
    cases += [
        ("frame_begin", {"t": "eye.frame.begin", "ask": ASK, "bytes": 123456, "sha256": SHA, "w": 640, "h": 480,
                         "mime": "image/jpeg"}),
        ("frame_end", {"t": "eye.frame.end", "ask": ASK}),
        ("sound_begin_5s", {"t": "eye.sound.begin", "ask": ASK, "bytes": 5 * 16000 * 2, "rate": 16000, "bits": 16,
                            "ch": 1}),
        ("sound_end", {"t": "eye.sound.end", "ask": ASK, "sha256": SHA}),
    ]
    return [(name, compact(msg)) for name, msg in cases]


def render() -> str:
    assert len(VIET.encode()) == 70, len(VIET.encode())
    assert len(cut_name(VIET).encode()) < NAME_MAX - 1, "the case must cut inside a character"
    out = [
        "# The Harness Eye's cable vocabulary vectors.",
        "# Generated by devices/harness-eye/firmware/scripts/gen_eye_vectors.py from the spec's message table. Do not",
        "# hand-edit.",
        "#",
        "#   read   <name>  <json>  <expected fields as compact JSON, or - when dropped>",
        "#   write  <name>  <json the Eye writes>",
        "",
    ]
    for name, text, expected in read_cases():
        out.append(f"read\t{name}\t{text}\t{compact(expected) if expected else '-'}")
    out.append("")
    for name, text in write_cases():
        out.append(f"write\t{name}\t{text}")
    out.append("")
    for line in out:
        assert "\n" not in line and line.count("\t") <= 3, line
    return "\n".join(out)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true",
                    help="exit non-zero if the file on disk differs from what this run would write")
    args = ap.parse_args()

    path = pathlib.Path(__file__).resolve().parent.parent / "test" / "vectors" / "eye_wire.txt"
    text = render()
    if args.check:
        if not path.exists():
            print(f"missing: {path}", file=sys.stderr)
            return 1
        if path.read_text(encoding="utf-8") != text:
            print(f"stale: {path}: re-run {pathlib.Path(__file__).name}", file=sys.stderr)
            return 1
        print(f"up to date: {path}")
        return 0
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    print(f"wrote {path} ({len(text.splitlines())} lines)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

#!/usr/bin/env python3
"""Every log line the firmware writes reaches the daemon's log only as printable ASCII (#5697).

The daemon keeps a dial's log line only when every byte is printable ASCII (cli/src/cable/dialPlainText.ts): a byte
outside it, such as a UTF-8 letter of someone's words, drops the whole line, by design. So a `—` or `·` in a log format
hides that line whenever it goes out as plain text: at boot, before the session's log framing starts, after it ends,
and in the `last:` replay of a crash. This fails on any string literal in an ESP_LOG*, ESP_EARLY_LOG*, ESP_DRAM_LOG* or
ESP_RETURN_ON_* / ESP_RETURN_VOID_ON_* / ESP_GOTO_ON_* call that holds a byte outside 0x20..0x7E, written as itself or as an escape
(\\xc2, \\u00b7, \\302). Comments are skipped.

    python3 -I test_log_ascii.py DIR...     (the folders whose .c and .h files the firmware builds)
"""
import pathlib
import re
import sys

CALL = re.compile(rb"\b(?:ESP_LOG[EWIDV]|ESP_EARLY_LOG[EWIDV]|ESP_DRAM_LOG[EWIDV]|ESP_(?:RETURN(?:_VOID)?|GOTO)_ON_(?:ERROR|FALSE)(?:_ISR)?)"
                  rb"\s*\(")
# A literal's escapes, read left to right so `\\\\` is one: those that write a byte outside ASCII are \x80..\xff, any \u
# or \U, and an octal \200..\377.
ESCAPE = re.compile(rb"\\(x[0-9a-fA-F]+|u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8}|[0-7]{1,3}|.)")


def high_escape(lit: bytes) -> bool:
    for m in ESCAPE.finditer(lit):
        e = m.group(1)
        if e[:1] in (b"u", b"U") or (e[:1] == b"x" and int(e[1:], 16) > 0x7E) or (e[:1] in b"01234567" and int(e, 8) > 0x7E):
            return True
    return False


def code_only(src: bytes) -> bytes:
    """[src] with its comments blanked (newlines kept, so line numbers hold) and its strings and characters as they are."""
    out, i, n = bytearray(), 0, len(src)
    while i < n:
        two = src[i : i + 2]
        if two == b"//":
            while i < n and src[i : i + 1] != b"\n":
                if src[i : i + 2] == b"\\\n":   # a backslash at the line's end carries the comment on
                    out += b"\n"
                    i += 1
                i += 1
        elif two == b"/*":
            end = src.find(b"*/", i + 2)
            end = n if end < 0 else end + 2
            out += b"\n" * src.count(b"\n", i, end)
            i = end
        elif src[i : i + 1] in (b'"', b"'"):
            q, j = src[i : i + 1], i + 1
            while j < n and src[j : j + 1] not in (q, b"\n"):
                j += 2 if src[j : j + 1] == b"\\" else 1
            out += src[i : j + 1]
            i = j + 1
        else:
            out += src[i : i + 1]
            i += 1
    return bytes(out)


def call_args(src: bytes, start: int) -> bytes:
    """The text from just after the call's '(' to its matching ')', strings and character literals skipped whole."""
    depth, i = 1, start
    while i < len(src) and depth:
        c = src[i : i + 1]
        if c in (b'"', b"'"):
            i += 1
            while i < len(src) and src[i : i + 1] != c:
                i += 2 if src[i : i + 1] == b"\\" else 1
        elif c == b"(":
            depth += 1
        elif c == b")":
            depth -= 1
        i += 1
    return src[start : i - 1]


def literals(args: bytes):
    """Each string literal in [args], as its source bytes."""
    i = 0
    while i < len(args):
        if args[i : i + 1] == b"'":
            i += 1
            while i < len(args) and args[i : i + 1] != b"'":
                i += 2 if args[i : i + 1] == b"\\" else 1
        elif args[i : i + 1] == b'"':
            j = i + 1
            while j < len(args) and args[j : j + 1] != b'"':
                j += 2 if args[j : j + 1] == b"\\" else 1
            yield args[i + 1 : j]
            i = j
        i += 1


def scan(root: pathlib.Path):
    for path in sorted(p for p in root.rglob("*") if p.suffix in (".c", ".h") and p.is_file()):
        src = code_only(path.read_bytes())
        for m in CALL.finditer(src):
            for lit in literals(call_args(src, m.end())):
                lit = lit.replace(b"\\\n", b"")   # a literal carried onto the next line
                if any(b < 0x20 or b > 0x7E for b in lit) or high_escape(lit):
                    line = src.count(b"\n", 0, m.start()) + 1
                    yield f"{path}:{line}: {lit.decode('utf-8', 'replace')}"


def main() -> int:
    if len(sys.argv) < 2:
        print(__doc__, file=sys.stderr)
        return 64
    bad, calls = [], 0
    for d in sys.argv[1:]:
        root = pathlib.Path(d)
        if not root.is_dir():
            print(f"test_log_ascii: no folder {d}", file=sys.stderr)
            return 1
        calls += sum(len(CALL.findall(code_only(p.read_bytes()))) for p in root.rglob("*") if p.suffix in (".c", ".h"))
        bad += list(scan(root))
    if calls == 0:
        print("test_log_ascii: found no log calls at all: the scan is broken", file=sys.stderr)
        return 1
    for b in bad:
        print(f"non-ASCII in a log format (the daemon drops the whole line): {b}", file=sys.stderr)
    if bad:
        return 1
    print(f"test_log_ascii: ok ({calls} log calls, every format printable ASCII)")
    return 0


if __name__ == "__main__":
    sys.exit(main())

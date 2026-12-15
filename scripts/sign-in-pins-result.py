#!/usr/bin/env python3
"""The weekly sign-in pin guard's verdict (#5412), as Markdown for the run's summary.

Reads result.json (cli/scripts/sign-in-pins.ts, through cli/e2e/signInPins/run.sh): each engine's sign-in page, where it
came from, and the daemon's own check of it against its pins (cli/src/lib/engineSignIn.ts `SIGN_IN_PINS`). Exits 0 only
when Claude Code's printed and BROWSER pages and Codex's printed page each came and passed; a run with no verdict (no
file, a page missing, anything not as written) is red, never green, and the summary says why.

With --output, the failed pins go to that file (GitHub's step outputs) as `failed=<engine>-<from>-<check>,...`: fixed
words only, checked here, for the job that writes the one issue. Nothing a package printed reaches it.
"""
import argparse
import json
import os
import re
import stat
import sys

EXPECTED = (("claude", "printed"), ("claude", "browser"), ("codex", "printed"))
VERDICTS = {"ok", "form", "scheme", "host", "path", "fragment", "client", "redirect", "unconfirmed", "none"}
VERSION = re.compile(r"[0-9]+\.[0-9]+\.[0-9]+")
# A page as the summary shows it: an http(s) URL of printable ASCII, bounded, with no backtick (it would end its code
# span), no `|` (it splits a table's cell even inside one) and no backslash. The packages print it: anything else is
# not shown.
PAGE = re.compile(r"https?://[\x21-\x5b\x5d-\x5f\x61-\x7b\x7d\x7e]{1,2040}")
# result.json as written is under a kilobyte a page; run.sh copies nothing larger than this.
MAX_BYTES = 65536
NAME = {"claude": "Claude Code", "codex": "Codex"}
WHAT = {"ok": "passes", "none": "no page came", "client": "client changed", "redirect": "return address changed",
        "unconfirmed": "unconfirmed: no BROWSER page passed",
        "host": "host changed", "path": "page path changed", "scheme": "not https", "fragment": "has a fragment",
        "form": "not a plain URL"}


def checks_of(path):
    """Each expected page's check, or None when the file is not as cli/scripts/sign-in-pins.ts writes it."""
    try:
        # Never through a link, and bounded: the file came out of a container the packages ran in.
        descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(descriptor, "rb") as file:
            if not stat.S_ISREG(os.fstat(file.fileno()).st_mode):
                return None
            raw = file.read(MAX_BYTES + 1)
        if len(raw) > MAX_BYTES:
            return None
        found = json.loads(raw.decode("utf-8"))
    except (OSError, ValueError, RecursionError):
        return None
    if not isinstance(found, list):
        return None
    checks = {}
    for check in found:
        if not isinstance(check, dict) or set(check) != {"engine", "from", "page", "verdict"}:
            return None
        if not all(isinstance(check[field], str) for field in ("engine", "from", "verdict")):
            return None
        key = (check["engine"], check["from"])
        page = check["page"]
        if key not in EXPECTED or key in checks or check["verdict"] not in VERDICTS:
            return None
        if not (page is None or isinstance(page, str)) or (page is None) != (check["verdict"] == "none"):
            return None
        checks[key] = check
    return checks if set(checks) == set(EXPECTED) else None


def main():
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("result")
    parser.add_argument("--claude", required=True, help="the Claude Code version checked")
    parser.add_argument("--codex", required=True, help="the Codex version checked")
    parser.add_argument("--output", help="GitHub's step output file")
    args = parser.parse_args()
    versions = {"claude": args.claude, "codex": args.codex}
    if not all(VERSION.fullmatch(v) for v in versions.values()):
        print("No result: a version is not a plain X.Y.Z.")
        return 1
    checks = checks_of(args.result)
    failed = []
    if checks is None:
        print("No result: the guard did not finish, or its result is not as written; see the run's log.")
        failed = ["run-none"]
    else:
        print("| Engine | Version | Page | Result | URL |")
        print("| --- | --- | --- | --- | --- |")
        for engine, origin in EXPECTED:
            check = checks[(engine, origin)]
            page = check["page"]
            shown = f"`{page}`" if page is not None and PAGE.fullmatch(page) else "(not shown)"
            print(f"| {NAME[engine]} | {versions[engine]} | {origin} | {WHAT[check['verdict']]} | {shown} |")
            if check["verdict"] != "ok":
                failed.append(f"{engine}-{origin}-{check['verdict']}")
    if args.output:
        with open(args.output, "a", encoding="utf-8") as file:
            file.write(f"failed={','.join(failed)}\n")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())

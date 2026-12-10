#!/usr/bin/env python3
"""How the PM, a leader or a builder of a team tab (docs/joining.md) waits on GitHub without spending a turn: run as a
background command, it asks GitHub every --every seconds for the issues and pull requests of each label changed since
--since, and exits at the first change, so the agent wakes only then.

An answer GitHub has not changed comes back 304 with the ETag sent, which GitHub does not count against the rate limit.
gh exits 1 on a 304 as on an error, so the status line of `gh api -i` tells them apart. GitHub ANDs a comma list of
labels, so each label is asked on its own.

Prints, on a change, then exits 0:
  #<number>\t<issue|pr>\t<updated_at>\t<labels, comma-joined>   one line per item, once even when two labels find it
  since\t<UTC time>                                              GitHub's own clock at the round's first answer: start
                                                                 again with --since it, and nothing is missed
Three failed asks in a row (network, sign-in, rate limit): names the last on stderr and exits 1. Usage errors: 2.
Usage: python3 scripts/watch-github.py [--since <UTC, ISO 8601>] [--every <seconds>] <label>...
"""
import argparse
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
import json
import subprocess
import sys
import time

FAILURES_IN_A_ROW = 3


def utc(moment):
    return moment.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def ask(label, since, etag):
    """GitHub's answer for [label]: (status or None, headers with lower-case names, body, gh's last stderr line)."""
    args = ["gh", "api", "-i", "-X", "GET", "repos/{owner}/{repo}/issues", "-f", f"labels={label}", "-f", "state=all",
            "-f", f"since={since}", "-f", "per_page=100"]
    if etag:
        args += ["-H", f"If-None-Match: {etag}"]
    done = subprocess.run(args, capture_output=True, text=True, stdin=subprocess.DEVNULL)
    head, _, body = done.stdout.replace("\r\n", "\n").partition("\n\n")
    lines = head.split("\n")
    status = None
    if lines[0].startswith("HTTP/") and len(lines[0].split()) > 1 and lines[0].split()[1].isdigit():
        status = int(lines[0].split()[1])
    headers = {}
    for text in lines[1:]:
        name, _, value = text.partition(":")
        headers[name.strip().lower()] = value.strip()
    said = [text for text in done.stderr.splitlines() if text.strip()]
    return status, headers, body, said[-1] if said else "no answer"


def watch(labels, since, every):
    etags = {}
    failures = 0
    while True:
        changed = {}
        round_time = None
        for label in labels:
            status, headers, body, said = ask(label, since, etags.get(label))
            if status in (200, 304):
                failures = 0
                if round_time is None and headers.get("date"):
                    round_time = parsedate_to_datetime(headers["date"])
                if status == 304:
                    continue
                if headers.get("etag"):
                    etags[label] = headers["etag"]
                for found in json.loads(body or "[]"):
                    kind = "pr" if found.get("pull_request") else "issue"
                    names = ",".join(name["name"] for name in found.get("labels", []))
                    changed[found["number"]] = f"#{found['number']}\t{kind}\t{found['updated_at']}\t{names}"
                continue
            failures += 1
            if failures >= FAILURES_IN_A_ROW:
                print(f"watch-github: {label}: {f'HTTP {status}' if status else said}", file=sys.stderr)
                return 1
        if changed:
            for number in sorted(changed):
                print(changed[number])
            print(f"since\t{utc(round_time or datetime.now(timezone.utc))}")
            return 0
        time.sleep(every)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--since", default=utc(datetime.now(timezone.utc)))
    parser.add_argument("--every", type=float, default=60)
    parser.add_argument("labels", nargs="+")
    options = parser.parse_args()
    return watch(options.labels, options.since, options.every)


if __name__ == "__main__":
    sys.exit(main())

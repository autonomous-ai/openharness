#!/usr/bin/env python3
"""How the PM, a leader or a builder of a team tab (docs/joining.md) waits on GitHub without spending a turn: run as a
background command, it asks GitHub every --every seconds for the issues and pull requests of each label changed since
--since, and exits at the first change, so the agent wakes only then.

An answer GitHub has not changed comes back 304 with the ETag sent, which GitHub does not count against the rate limit.
gh exits 1 on a 304 as on an error, so the status line of `gh api -i` tells them apart. GitHub ANDs a comma list of
labels, so each label is asked on its own.

Prints, on a change, then exits 0:
  #<number>\t<issue|pr>\t<updated_at>\t<labels, comma-joined>   one line per item, once even when two labels find it
  since\t<UTC time>                                              where to start again from with --since: each label's
                                                                 last answer by GitHub's clock, less 5 seconds, the
                                                                 earliest of them, so nothing is missed
An item with a --skip label wakes no one. With --quiet-tab <tab id> (a leader's own tab), neither does an item whose
change since --since is only comments signed with that tab's hidden marker by a member of the repository: the leader's
own and its builders' and testers', whose pings already carry what needs it. Anything else on it wakes as before:
another signer's comment, a change after its last such comment, a close or merge, a failed ask.
Three failed asks in a row (network, sign-in, rate limit, an answer that is not JSON) or no gh: names it on stderr and
exits 1. Usage errors: 2.
Usage: python3 scripts/watch-github.py [--since <UTC, ISO 8601>] [--every <seconds>] [--skip <label>]...
                                       [--quiet-tab <tab id>] <label>...
"""
import argparse
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
import json
import re
import subprocess
import sys
import time

FAILURES_IN_A_ROW = 3
PER_PAGE = 100
# GitHub's lists can lag a few seconds behind a write: the next since starts this much before an answer's time, so an
# item written just before it comes back once more rather than never.
OVERLAP = timedelta(seconds=5)
# A comment write and the item's updated_at can differ by a moment.
SAME_WRITE = timedelta(seconds=2)
MEMBERS = {"OWNER", "MEMBER", "COLLABORATOR"}


def utc(moment):
    return moment.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def moment(text):
    """An ISO 8601 time (UTC when it names no zone); ValueError when it is not one."""
    found = datetime.fromisoformat(text.replace("Z", "+00:00"))
    return found if found.tzinfo else found.replace(tzinfo=timezone.utc)


def ask(label, since, etag):
    """GitHub's answer for [label]: (status or None, headers with lower-case names, body, gh's last stderr line)."""
    return get("repos/{owner}/{repo}/issues", [f"labels={label}", "state=all", f"since={utc(since)}", "sort=updated",
                                               "direction=asc", f"per_page={PER_PAGE}"], etag)


def get(path, fields, etag=None):
    """GitHub's answer for GET [path] with [fields]: (status or None, headers with lower-case names, body, gh's last
    stderr line)."""
    args = ["gh", "api", "-i", "-X", "GET", path]
    for field in fields:
        args += ["-f", field]
    if etag:
        args += ["-H", f"If-None-Match: {etag}"]
    # UTF-8 whatever the system's code page: issue text carries any language (Windows reads cp1252 by default).
    done = subprocess.run(args, capture_output=True, encoding="utf-8", errors="replace", stdin=subprocess.DEVNULL)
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


def own_comments_only(found, since, marker):
    """Whether all that changed [found] since [since] is comments by members carrying [marker]; any doubt is a no."""
    if found.get("closed_at") and moment(found["closed_at"]) >= since:
        return False
    status, _, body, _ = get(f"repos/{{owner}}/{{repo}}/issues/{found['number']}/comments",
                             [f"since={utc(since)}", f"per_page={PER_PAGE}"])
    try:
        comments = json.loads(body) if status == 200 else None
    except ValueError:
        return False
    if not isinstance(comments, list) or not comments or len(comments) >= PER_PAGE:
        return False
    if not all(isinstance(said, dict) and said.get("author_association") in MEMBERS
               and marker.search(said.get("body") or "") for said in comments):
        return False
    return moment(found["updated_at"]) <= max(moment(said["updated_at"]) for said in comments) + SAME_WRITE


def watch(labels, start, every, skip, quiet_tab=None):
    # A tab's hidden marker carries its whole id; --quiet-tab may give its first characters, as the tab's label does.
    marker = quiet_tab and re.compile(
        r"<!--\s*harness-agent:\S+\s+role:\S+\s+tab:" + re.escape(quiet_tab) + r"\w*\s*-->")
    since = {label: start for label in labels}  # each label's own since: a full page moves it on
    answered = {}  # each label's last answer, by GitHub's clock, less the overlap
    etags = {}
    failures = 0
    while True:
        changed, cut = {}, []
        for label in labels:
            status, headers, body, said = ask(label, since[label], etags.get(label))
            items = []
            if status == 200:
                try:
                    items = json.loads(body or "[]")
                    if not isinstance(items, list):
                        raise ValueError(body)
                except ValueError:
                    status, said = None, "not JSON"
            if status not in (200, 304):
                failures += 1
                if failures >= FAILURES_IN_A_ROW:
                    print(f"watch-github: {label}: {f'HTTP {status}' if status else said}", file=sys.stderr)
                    return 1
                continue
            failures = 0
            if headers.get("date"):
                answered[label] = parsedate_to_datetime(headers["date"]) - OVERLAP
            if status == 304:
                continue
            etags[label] = headers.get("etag")
            if len(items) >= PER_PAGE:
                # More than a page changed: what comes after its last item is asked for next, from there.
                since[label] = moment(items[-1]["updated_at"])
                etags.pop(label, None)
                cut.append(since[label])
            for found in items:
                names = [name["name"] for name in found.get("labels", [])]
                if skip.intersection(names) or (marker and own_comments_only(found, since[label], marker)):
                    continue
                kind = "pr" if found.get("pull_request") else "issue"
                changed[found["number"]] = f"#{found['number']}\t{kind}\t{found['updated_at']}\t{','.join(names)}"
        if changed:
            for number in sorted(changed):
                print(changed[number])
            print(f"since\t{utc(min([answered.get(label, since[label]) for label in labels] + cut))}")
            return 0
        time.sleep(every)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--since", default=utc(datetime.now(timezone.utc)))
    parser.add_argument("--every", type=float, default=300)
    parser.add_argument("--skip", action="append", default=[], help="an item with this label wakes no one")
    parser.add_argument("--quiet-tab", help="an item changed only by comments signed with this tab wakes no one")
    parser.add_argument("labels", nargs="+")
    options = parser.parse_args()
    try:
        start = moment(options.since)
    except ValueError:
        parser.error(f"--since {options.since}: not an ISO 8601 time, such as 2026-12-10T09:00:00Z")
    try:
        return watch(options.labels, start, options.every, set(options.skip), options.quiet_tab)
    except FileNotFoundError:
        print("watch-github: gh is not installed", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())

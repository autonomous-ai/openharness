#!/usr/bin/env python3
"""Turns on a shared thing of the team tabs (docs/joining.md): a test machine, a device, the heavy GitHub workflows.
One holder at a time, the rest in order, and no message between agents for it: whoever waits runs `take` as a
background command, which ends when the turn is theirs. The record is one open GitHub issue per thing, titled
"Turn: <thing>" and labelled `turn`, whose comments are its log, so it works from any machine and any tab.

  take <thing> --as <name> [--for <words>]    join the queue (once), then wait until the turn is <name>'s and no hold
                                              stands; prints "yours\t<thing>" and exits 0
  give <thing> --as <name>                    leave it, holding or waiting (a leader gives for a silent holder)
  hold <thing> --as <name> --until <UTC> --for <words>
                                              nobody new gets it until then (the person needs the machine); it ends
                                              at that time or at `give <thing> --as <name>`
  show <thing>                                the holder, the queue and any hold, one per line

Only comments by members of the repository count. A wait asks GitHub every --every seconds (60), with an ETag, so an
unchanged answer costs nothing. Three failed asks in a row or no gh: names it on stderr and exits 1. Usage errors: 2.
"""
import argparse
from datetime import datetime, timezone
import json
import re
import subprocess
import sys
import time

FAILURES_IN_A_ROW = 3
PER_PAGE = 100
LABEL = "turn"
MEMBERS = {"OWNER", "MEMBER", "COLLABORATOR"}
# The first line of each comment the script writes: what happened and to whom, the rest is for people.
ENTRY = re.compile(r"\A<!-- turn:(take|give|hold) name:(\S+)(?: until:(\S+))? -->")


class Failed(Exception):
    pass


def now():
    return datetime.now(timezone.utc)


def moment(text):
    """An ISO 8601 time (UTC when it names no zone); ValueError when it is not one."""
    found = datetime.fromisoformat(text.replace("Z", "+00:00"))
    return found if found.tzinfo else found.replace(tzinfo=timezone.utc)


def gh(path, fields=(), method="GET", etag=None):
    """GitHub's answer: (status, headers with lower-case names, parsed body or None). Failed when it gave none."""
    args = ["gh", "api", "-i", "-X", method, path]
    for field in fields:
        args += ["-f", field]
    if etag:
        args += ["-H", f"If-None-Match: {etag}"]
    done = subprocess.run(args, capture_output=True, encoding="utf-8", errors="replace", stdin=subprocess.DEVNULL)
    head, _, body = done.stdout.replace("\r\n", "\n").partition("\n\n")
    lines = head.split("\n")
    parts = lines[0].split()
    if not lines[0].startswith("HTTP/") or len(parts) < 2 or not parts[1].isdigit():
        said = [text for text in done.stderr.splitlines() if text.strip()]
        raise Failed(said[-1] if said else "no answer")
    status = int(parts[1])
    headers = {}
    for text in lines[1:]:
        name, _, value = text.partition(":")
        headers[name.strip().lower()] = value.strip()
    if status == 304:
        return status, headers, None
    if status >= 300:
        raise Failed(f"HTTP {status}")
    try:
        return status, headers, json.loads(body) if body.strip() else None
    except ValueError:
        raise Failed("not JSON")


def issue_of(thing, make):
    """The number of the thing's open issue, the oldest when two were made at once; with [make], made when missing."""
    title = f"Turn: {thing}"
    _, _, found = gh("repos/{owner}/{repo}/issues", [f"labels={LABEL}", "state=open", f"per_page={PER_PAGE}"])
    numbers = sorted(item["number"] for item in found or [] if item.get("title") == title)
    if numbers or not make:
        return numbers[0] if numbers else None
    body = (f"The turn on {thing}, one holder at a time, kept by `scripts/turn.py` (docs/joining.md). Its comments are "
            "the log; leave this issue open.")
    _, _, made = gh("repos/{owner}/{repo}/issues", ["title=" + title, "body=" + body, f"labels[]={LABEL}"], "POST")
    return made["number"]


def log(number):
    """The issue's entries, oldest first: (what, name, until or None)."""
    entries, page = [], 1
    while True:
        _, _, said = gh(f"repos/{{owner}}/{{repo}}/issues/{number}/comments", [f"per_page={PER_PAGE}", f"page={page}"])
        for comment in said or []:
            found = ENTRY.match(comment.get("body") or "")
            if found and comment.get("author_association") in MEMBERS:
                entries.append((found.group(1), found.group(2), found.group(3)))
        if len(said or []) < PER_PAGE:
            return entries
        page += 1


def state(entries, at):
    """(queue, hold): the names in order, the first holding, and the hold standing at [at] as (name, until) or None."""
    queue, hold = [], None
    for what, name, until in entries:
        if what == "take" and name not in queue:
            queue.append(name)
        elif what == "give":
            if name in queue:
                queue.remove(name)
            if hold and hold[0] == name:
                hold = None
        elif what == "hold":
            try:
                hold = (name, moment(until))
            except (TypeError, ValueError):
                continue
    if hold and hold[1] <= at:
        hold = None
    return queue, hold


def say(number, what, name, words, until=None):
    marker = f"<!-- turn:{what} name:{name}" + (f" until:{until}" if until else "") + " -->"
    gh(f"repos/{{owner}}/{{repo}}/issues/{number}/comments", [f"body={marker}\n{words}"], "POST")


def take(thing, name, why, every):
    number = issue_of(thing, make=True)
    while True:
        queue, _ = state(log(number), now())
        if name not in queue:
            say(number, "take", name, f"**{name}** waits for the turn on {thing}" + (f": {why}" if why else "."))
        # Two agents that found no issue at once each made one: the oldest is the record, so join it too.
        oldest = issue_of(thing, make=False)
        if oldest in (None, number):
            break
        number = oldest
    etag, entries, failures = None, None, 0
    while True:
        try:
            status, headers, _ = gh(f"repos/{{owner}}/{{repo}}/issues/{number}", etag=etag)
            if status == 200 or entries is None:
                etag = headers.get("etag")
                entries = log(number)
            failures = 0
        except Failed as failure:
            failures += 1
            if failures >= FAILURES_IN_A_ROW:
                raise
            print(f"turn: {thing}: {failure}; asking again", file=sys.stderr)
        if entries is not None:
            queue, hold = state(entries, now())
            if name not in queue:
                print(f"turn: {thing}: {name} is no longer in the queue (given for it)", file=sys.stderr)
                return 1
            if not hold and queue[0] == name:
                print(f"yours\t{thing}")
                return 0
        time.sleep(every)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("what", choices=["take", "give", "hold", "show"])
    parser.add_argument("thing")
    parser.add_argument("--as", dest="name")
    parser.add_argument("--for", dest="why", default="")
    parser.add_argument("--until")
    parser.add_argument("--every", type=float, default=60)
    options = parser.parse_args()
    if options.what != "show" and not (options.name and re.fullmatch(r"[\w.@-]+", options.name)):
        parser.error(f"{options.what} needs --as <name>, one word")
    until = None
    if options.what == "hold":
        try:
            until = moment(options.until or "")
        except ValueError:
            parser.error("hold needs --until <UTC, ISO 8601>, such as 2026-12-25T10:30:00Z")
    try:
        if options.what == "take":
            return take(options.thing, options.name, options.why, options.every)
        number = issue_of(options.thing, make=options.what == "hold")
        if options.what == "show":
            queue, hold = state(log(number), now()) if number else ([], None)
            print(f"holder\t{queue[0] if queue and not hold else '-'}")
            print(f"waiting\t{','.join(queue[1:] if queue and not hold else queue) or '-'}")
            if hold:
                print(f"hold\t{hold[0]}\tuntil {hold[1].strftime('%Y-%m-%dT%H:%M:%SZ')}")
            return 0
        if options.what == "give":
            if number is None:
                raise Failed("no open issue for it yet (GitHub can list a new one a few seconds late): try again")
            say(number, "give", options.name, f"**{options.name}** gives the turn on {options.thing} back.")
            return 0
        stamp = until.strftime("%Y-%m-%dT%H:%M:%SZ")
        say(number, "hold", options.name, f"**{options.name}** holds {options.thing} until {stamp}: {options.why}",
            stamp)
        return 0
    except Failed as failure:
        print(f"turn: {options.thing}: {failure}", file=sys.stderr)
        return 1
    except FileNotFoundError:
        print("turn: gh is not installed", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())

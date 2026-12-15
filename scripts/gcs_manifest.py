#!/usr/bin/env python3
"""Merge a change into a release manifest and write it only over the generation it was read at (#5421): the one
manifest write of every release publisher, beside gcs_put_once.py, their one versioned upload.

A manifest is read-modify-written by several publishers (the CLI, staging, the pty payload, the managed runtimes, the
Desktop). A plain write lets the last of two overlapping ones drop the other's entry. So this reads the manifest's
generation (#5051's rule: gcloud's own not-found is generation 0, any other failure stops), reads it pinned there,
merges the change, checks that every entry the change does not name is as it was read, and writes with
--if-generation-match. When another writer got there first, it reads, merges and tries again, at most three times, and
says so each time. A manifest, or a named entry, that does not read as a JSON object stops it, as does a published
version newer than the one being written (--not-older): it never writes a merge that drops or moves back an entry.

Usage: gcs_manifest.py <gs://bucket/…/metadata.json> <change>… [--not-older <version> <path>…]
       gcs_manifest.py --local <src.json> <dst.json> <change>…   a dry run's merge, file to file: the same merge and
                                                                  check, no bucket; a missing or empty src is {}
  keys <doc.json>                 each top-level entry of doc.json, whole
  platforms <name> <entries.json> the given platforms under <name>; its other platforms stay
  --not-older <version> <path>…   refuse when an entry a path names ("cli", "pty.win32-x64") was published at a newer
                                  release than <version> (a prerelease by its core)
"""
import importlib.util
import json
import os
import re
import subprocess
import sys
import tempfile

# gcs_put_once.py beside this file, by its path: -I keeps this folder off sys.path, so no other module of the name runs.
_spec = importlib.util.spec_from_file_location("gcs_put_once", os.path.join(os.path.dirname(os.path.realpath(__file__)),
                                                                            "gcs_put_once.py"))
put_once = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(put_once)
ABSENT, LOST_RACE, OBJECT, gcloud = put_once.ABSENT, put_once.LOST_RACE, put_once.OBJECT, put_once.gcloud

TRIES = 3
NO_CACHE = "no-cache, no-store, must-revalidate"
RELEASE = re.compile(r"([0-9]+)\.([0-9]+)\.([0-9]+)(?:-[0-9A-Za-z.]+)?")


class Stop(RuntimeError):
    """A reason this write cannot happen; nothing was written."""


def usage(message):
    print(f"error: {message}\n\n{__doc__.split(chr(10) + chr(10))[-1]}", file=sys.stderr)
    sys.exit(2)


def load(path):
    try:
        with open(path) as source:
            value = json.load(source)
    except (OSError, ValueError) as error:
        usage(f"{path} does not read as JSON ({error})")
    if not isinstance(value, dict):
        usage(f"{path} does not hold a JSON object")
    return value


def parse(argv):
    """The target ((uri,) or (src, dst) with --local), the changes [(kind, name, value)] and the --not-older check,
    read in full before any call."""
    if argv[:1] == ["--local"]:
        if len(argv) < 3:
            usage("--local takes a source and a destination file")
        target, rest = (argv[1], argv[2]), argv[3:]
    elif argv and OBJECT.fullmatch(argv[0]) and ".." not in argv[0].split("/"):
        target, rest = (argv[0],), argv[1:]
    else:
        usage("the first argument is the manifest's literal gs://bucket/object path, or --local")
    changes, not_older = [], None
    while rest:
        if rest[0] == "--not-older":
            if len(rest) < 3 or not RELEASE.fullmatch(rest[1]):
                usage("--not-older takes a release version and at least one entry path")
            not_older, rest = (rest[1], rest[2:]), []
        elif rest[0] == "keys" and len(rest) >= 2:
            changes += [("key", name, value) for name, value in load(rest[1]).items()]
            rest = rest[2:]
        elif rest[0] == "platforms" and len(rest) >= 3:
            changes.append(("platforms", rest[1], load(rest[2])))
            rest = rest[3:]
        else:
            usage(f"no change reads {' '.join(rest[:3])!r}")
    names = [name for _, name, _ in changes]
    if not changes or len(set(names)) != len(names):
        usage("name each entry once, in at least one change")
    if any(kind == "key" and not isinstance(value, dict) for kind, _, value in changes):
        usage("each entry keys names is a JSON object")
    return target, changes, not_older


def generation(run, uri):
    """The manifest's generation, 0 when gcloud says it is not there."""
    try:
        out = run("storage", "objects", "describe", uri, "--format=value(generation)").strip()
    except RuntimeError as error:
        if ABSENT.search(str(error)):
            return 0
        raise Stop(f"cannot read {uri}'s generation: {error}") from None
    if not re.fullmatch(r"[0-9]+", out):
        raise Stop(f"{uri}'s generation {out!r} is not a number")
    return int(out)


def read(run, uri, at):
    """The manifest pinned at generation at, {} at 0."""
    if at == 0:
        return {}
    with tempfile.NamedTemporaryFile(suffix=".json") as copy:
        try:
            run("storage", "cp", f"{uri}#{at}", copy.name)
        except RuntimeError as error:
            raise Stop(f"cannot read {uri}#{at}: {error}") from None
        raw = open(copy.name, encoding="utf-8").read()
    try:
        document = json.loads(raw) if raw.strip() else {}
    except ValueError as error:
        raise Stop(f"{uri}#{at} is not a JSON object ({error})") from None
    if not isinstance(document, dict):
        raise Stop(f"{uri}#{at} is not a JSON object")
    return document


def release(version):
    match = RELEASE.fullmatch(str(version))
    return tuple(map(int, match.groups())) if match else None


def check_not_older(document, not_older):
    version, paths = not_older
    for path in paths:
        held = document
        for part in path.split("."):
            held = held.get(part) if isinstance(held, dict) else None
        held = held.get("version") if isinstance(held, dict) else None
        if held is None:
            continue
        if release(held) is None:
            raise Stop(f"the published {held} ({path}) is no release version")
        if release(version) < release(held):
            raise Stop(f"{version} is older than the published {held} ({path})")


def merge(document, changes):
    """The document with each change applied; every entry no change names, and every platform a `platforms` change
    does not name, is as it was read (#5051's check, made general)."""
    merged = dict(document)
    for kind, name, value in changes:
        if kind == "key":
            merged[name] = value
            continue
        held = document.get(name, {})
        if not isinstance(held, dict):
            raise Stop(f"{name} is not a JSON object in the manifest; nothing was merged into it")
        merged[name] = {**held, **value}
    named = {name for _, name, _ in changes}
    kept = [key for key in document if key not in named]
    if any(key not in merged or merged[key] != document[key] for key in kept):
        raise Stop("the merge changed or dropped an entry it does not name")
    for kind, name, value in changes:
        if kind == "platforms":
            held = document.get(name, {})
            if any(merged[name].get(platform) != entry for platform, entry in held.items() if platform not in value):
                raise Stop(f"the merge changed or dropped a {name} platform it does not name")
    return merged


def write(uri, changes, not_older, run=gcloud, log=print):
    """Merge the changes into the manifest at uri and write them over the generation they were read at."""
    seen = []
    for attempt in range(1, TRIES + 1):
        at = generation(run, uri)
        seen.append(at)
        document = read(run, uri, at)
        if not_older:
            check_not_older(document, not_older)
        merged = merge(document, changes)
        with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as out:
            json.dump(merged, out, indent=2)
            out.write("\n")
        try:
            run("storage", "cp", out.name, uri, f"--if-generation-match={at}",
                "--content-type=application/json", f"--cache-control={NO_CACHE}")
        except RuntimeError as error:
            if not LOST_RACE.search(str(error)):
                raise Stop(f"cannot write {uri}: {error}") from None
            if attempt < TRIES:
                log(f">> {uri} changed since it was read (generation {at}): reading it again, try {attempt + 1} of {TRIES}")
            continue
        finally:
            os.unlink(out.name)
        log(f">> merged {', '.join(name for _, name, _ in changes)} into {uri} (over generation {at})")
        return
    raise Stop(f"{uri} changed while it was written {TRIES} times (generations {', '.join(map(str, seen))}); "
               "nothing was written: run the publish again")


def merge_local(src, dst, changes, not_older):
    """A dry run's merge: src (missing or empty is {}) merged and checked as a bucket write would be, into dst."""
    try:
        raw = open(src, encoding="utf-8").read()
    except FileNotFoundError:
        raw = ""
    try:
        document = json.loads(raw) if raw.strip() else {}
    except ValueError as error:
        raise Stop(f"{src} is not a JSON object ({error})") from None
    if not isinstance(document, dict):
        raise Stop(f"{src} is not a JSON object")
    if not_older:
        check_not_older(document, not_older)
    with open(dst, "w") as out:
        json.dump(merge(document, changes), out, indent=2)
        out.write("\n")


def main(argv=None):
    target, changes, not_older = parse(sys.argv[1:] if argv is None else argv)
    try:
        if len(target) == 2:
            merge_local(*target, changes, not_older)
        else:
            write(target[0], changes, not_older)
    except (Stop, OSError, subprocess.SubprocessError) as error:
        print(f"error: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())

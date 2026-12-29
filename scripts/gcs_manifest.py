#!/usr/bin/env python3
"""Merge a change into a release manifest and write it only over the generation it was read at (#5421): the one
manifest write of every release publisher, beside gcs_put_once.py, their one versioned upload.

A manifest is read-modify-written by several publishers (the CLI, staging, the pty payload, the managed runtimes, the
Desktop). A plain write lets the last of two overlapping ones drop the other's entry. So this reads the manifest's
generation (#5051's rule: gcloud's own not-found is generation 0, any other failure stops), reads it pinned there,
merges the change, checks that every entry the change does not name is as it was read, and writes with
--if-generation-match. When another writer got there first, it reads, merges and tries again, at most three times, and
says so each time. A manifest, or a named entry, that does not read as a JSON object stops it, as does a published
version newer than the one being written (--not-older), or a key that no longer holds the version a release counted
from (--held): it never writes a merge that drops or moves back an entry.

usage: gcs_manifest.py [--check] <gs://bucket/…/metadata.json> <change>… [--held <path> <version>]
                       [--at <generation>] [--preview <file>] [--not-older <version> <path>…] [--desktop-shape]
       gcs_manifest.py --local <src.json> <dst.json> <change>…   a dry run's merge, file to file: the same merge and
                                                                  check, no bucket; a missing or empty src is {}
  keys <doc.json>                 each top-level entry of doc.json, whole
  fields <name> <doc.json>        the given fields of the entry <name> (a runtime's platforms, a board's release); its
                                  other fields stay
  --held <path> <version>         refuse unless the entry a path names holds that version ("" for none): a release
                                  that counted its version from it stops when someone published meanwhile
  --at <generation>               write only over that generation, the one the caller read and checked: another
                                  writer in between stops it, never read again (the repoint's and the Desktop
                                  release's fail-closed write)
  --not-older <version> <path>…   refuse when an entry a path names ("cli", "pty.win32-x64") was published at a newer
                                  release than <version> (a prerelease by its core)
  --desktop-shape                 the Desktop manifest's rule after the bridge: no desktop-* key is written again, and
                                  no tim-* key goes onto a manifest with desktop-* keys and no tim-* key. The live
                                  Desktop manifest (harness/desktop/metadata.json) refuses desktop-* keys without it
  --check                         read, merge and check as the write would, and write nothing: a release stops before
                                  its uploads when the manifest it would write cannot be read or merged. The one
                                  read of a manifest before a publish (#5434)
  --preview <file>                with --check, the manifest the write would make goes to <file> (a dry run's)
"""
import atexit
import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile

# Python reads compiled files only from a new, empty folder, so what runs is the reviewed source (#5260).
sys.pycache_prefix = tempfile.mkdtemp()
sys.dont_write_bytecode = True
atexit.register(shutil.rmtree, sys.pycache_prefix, True)

# gcs_put_once.py beside this file, by its path: -I keeps this folder off sys.path, so no other module of the name runs.
_spec = importlib.util.spec_from_file_location("gcs_put_once", os.path.join(os.path.dirname(os.path.realpath(__file__)),
                                                                            "gcs_put_once.py"))
put_once = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(put_once)
ABSENT, LOST_RACE, OBJECT, gcloud = put_once.ABSENT, put_once.LOST_RACE, put_once.OBJECT, put_once.gcloud

TRIES = 3
DEPTH = 64
NO_CACHE = "no-cache, no-store, must-revalidate"
RELEASE = re.compile(r"([0-9]+)\.([0-9]+)\.([0-9]+)(?:-[0-9A-Za-z.]+)?")
# The live Desktop manifest, as release-desktop.yml and upload-desktop.sh name it.
DESKTOP = re.compile(r"gs://[a-z0-9._-]+/harness/desktop/metadata\.json")


class Stop(RuntimeError):
    """A reason this write cannot happen; nothing was written."""


class Moved(RuntimeError):
    """The generation read is gone before its pinned read: another writer landed in between, a lost race."""


def no_constant(name):
    raise ValueError(f"{name} is no JSON number")


def finite(text):
    value = float(text)
    if value in (float("inf"), float("-inf")):
        raise ValueError(f"{text} is past a double")
    return value


def document_of(raw, where):
    """The JSON object raw holds ({} when empty), or Stop naming where: never NaN or Infinity, which JSON cannot write
    back, and never a traceback for bytes that are not UTF-8 or nesting past Python's limit."""
    try:
        document = json.loads(raw.decode("utf-8"), parse_constant=no_constant, parse_float=finite) if raw.strip() else {}
    except (ValueError, RecursionError) as error:
        raise Stop(f"{where} is not a JSON object ({error.__class__.__name__}: {str(error)[:80]})") from None
    if not isinstance(document, dict):
        raise Stop(f"{where} is not a JSON object")
    # A manifest is a few levels deep; one nested past DEPTH would overflow the merge's compare and the write.
    level = [document]
    for _ in range(DEPTH):
        level = [child for value in level for child in (value.values() if isinstance(value, dict) else value)
                 if isinstance(child, (dict, list))]
        if not level:
            return document
    raise Stop(f"{where} is not a JSON object (nested deeper than {DEPTH})")


def usage(message):
    print(f"error: {message}\n\n{__doc__.split(chr(10) + chr(10))[-1]}", file=sys.stderr)
    sys.exit(2)


def load(path):
    try:
        with open(path) as source:
            # The same JSON the write gives back: never NaN or Infinity, which --check would pass and the write refuse.
            value = json.load(source, parse_constant=no_constant, parse_float=finite)
    except (OSError, ValueError, RecursionError) as error:
        usage(f"{path} does not read as JSON ({error})")
    if not isinstance(value, dict):
        usage(f"{path} does not hold a JSON object")
    return value


def parse(argv):
    """The target ((uri,) or (src, dst) with --local), the changes [(kind, name, value)] and the --not-older check,
    read in full before any call."""
    if argv in (["--help"], ["-h"]):
        print(__doc__.split(chr(10) + chr(10))[-1], end="")
        sys.exit(0)
    check = argv[:1] == ["--check"]
    if check:
        argv = argv[1:]
    if argv[:1] == ["--local"] and not check:
        if len(argv) < 3:
            usage("--local takes a source and a destination file")
        target, rest = (argv[1], argv[2]), argv[3:]
    elif argv and OBJECT.fullmatch(argv[0]) and ".." not in argv[0].split("/"):
        target, rest = (argv[0],), argv[1:]
    else:
        usage("the first argument is the manifest's literal gs://bucket/object path, or --local")
    changes, checks = [], {}
    while rest:
        if rest[0] == "--not-older" and "not_older" not in checks:
            # Its paths end where the next option or change begins; a path is never an option (#5421's review).
            paths = []
            for item in rest[2:]:
                if item.startswith("--") or item in ("keys", "fields"):
                    break
                paths.append(item)
            if len(rest) < 3 or not RELEASE.fullmatch(rest[1]) or not paths or any(p.startswith("-") for p in paths):
                usage("--not-older takes a release version and at least one entry path")
            checks["not_older"], rest = (rest[1], paths), rest[2 + len(paths):]
        elif rest[0] == "--held" and "held" not in checks:
            if len(rest) < 3 or not rest[1] or not (rest[2] == "" or RELEASE.fullmatch(rest[2])):
                usage("--held takes an entry path and the release version it holds, or \"\" for none")
            checks["held"], rest = (rest[1], rest[2]), rest[3:]
        elif rest[0] == "--desktop-shape" and "desktop_shape" not in checks:
            checks["desktop_shape"], rest = True, rest[1:]
        elif rest[0] == "--at" and "at" not in checks:
            if len(rest) < 2 or not re.fullmatch(r"[0-9]+", rest[1]):
                usage("--at takes the generation the manifest was read at")
            checks["at"], rest = int(rest[1]), rest[2:]
        elif rest[0] == "--preview" and "preview" not in checks:
            if len(rest) < 2 or not rest[1] or rest[1].startswith("-"):
                usage("--preview takes the file a dry run's manifest goes to")
            checks["preview"], rest = rest[1], rest[2:]
        elif rest[0] == "keys" and len(rest) >= 2:
            changes += [("key", name, value) for name, value in load(rest[1]).items()]
            rest = rest[2:]
        elif rest[0] == "fields" and len(rest) >= 3:
            changes.append(("fields", rest[1], load(rest[2])))
            rest = rest[3:]
        else:
            usage(f"no change reads {' '.join(rest[:3])!r}")
    names = [name for _, name, _ in changes]
    if not changes or len(set(names)) != len(names):
        usage("name each entry once, in at least one change")
    # A change names a top-level entry: a dot would be read as a path and written as a key.
    if any(not name or "." in name for name in names):
        usage("an entry a change names is a top-level key, with no dot")
    if "preview" in checks and not check:
        usage("--preview goes with --check: a write previews nothing")
    if "at" in checks and len(target) == 2:
        usage("--at names a bucket generation: --local has none")
    if any(kind == "key" and not isinstance(value, dict) for kind, _, value in changes):
        usage("each entry keys names is a JSON object")
    # The Desktop manifest's rule (desktop/RELEASE.md, "Tim: the bridge release"): the desktop-* keys stay frozen at the
    # bridge, 1.4.77. Held on the names, before anything is read, so a rerun of entries already there is refused too; on
    # the live Desktop manifest whether or not --desktop-shape asks.
    if any(name.startswith("desktop-") for name in names) and ("desktop_shape" in checks or DESKTOP.fullmatch(target[0])):
        print("error: the desktop-* keys stay frozen at the bridge release and nothing writes them again; nothing was "
              "written", file=sys.stderr)
        sys.exit(1)
    if "desktop_shape" in checks:
        checks["desktop_shape"] = names
    return target, changes, checks, check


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
    """The manifest pinned at generation at, {} at 0. A generation gone before its read is Moved, a lost race."""
    if at == 0:
        return {}
    with tempfile.NamedTemporaryFile(suffix=".json") as copy:
        try:
            run("storage", "cp", f"{uri}#{at}", copy.name)
        except RuntimeError as error:
            if ABSENT.search(str(error)) or "matched no objects" in str(error):
                raise Moved() from None
            raise Stop(f"cannot read {uri}#{at}: {error}") from None
        raw = open(copy.name, "rb").read()
    return document_of(raw, f"{uri}#{at}")


def release(version):
    match = RELEASE.fullmatch(str(version))
    return tuple(map(int, match.groups())) if match else None


def entry(document, path):
    """The entry a dotted path names, None when it is not there; one that is there and no object stops."""
    held = document
    for part in path.split("."):
        held = held.get(part) if isinstance(held, dict) else None
    if held is not None and not isinstance(held, dict):
        raise Stop(f"the manifest's {path} entry is {type(held).__name__} {repr(held)[:60]}, not an object")
    return held


def check(document, checks):
    """--held, --not-older and --desktop-shape against what was read."""
    if "desktop_shape" in checks:
        # publish-desktop-manifest.py's rule, for a write of named keys (desktop/RELEASE.md, "Tim: the bridge release"):
        # the desktop-* keys stay frozen at the bridge (1.4.77), the release that moved installs from before Tim.
        # A desktop-* name never gets here: parse() refuses it before anything is read.
        names = checks["desktop_shape"]
        if any(name.startswith("tim-") for name in names) and not any(key.startswith("tim-") for key in document) and \
                any(key.startswith("desktop-") for key in document):
            raise Stop("this manifest has desktop-* keys and no tim-* key, so the bridge release has not reached it: "
                       "tim-* keys go only where the bridge put them; nothing was written")
    if "held" in checks:
        path, want = checks["held"]
        held = (entry(document, path) or {}).get("version")
        if (held or "") != want:
            raise Stop(f"{path} holds {held or 'none'}, not {want or 'none'}: someone published meanwhile; nothing was "
                       "written")
    if "not_older" not in checks:
        return
    version, paths = checks["not_older"]
    for path in paths:
        named = entry(document, path) or {}
        if "version" not in named:
            continue
        held = named["version"]   # null is no release, never an absent entry (runtimeManifest.mjs refused it too)
        if held is None:
            raise Stop(f"the published None ({path}) is no release version")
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
        merged[name] = {**(entry(document, name) or {}), **value}
    named = {name for _, name, _ in changes}
    kept = [key for key in document if key not in named]
    if any(key not in merged or merged[key] != document[key] for key in kept):
        raise Stop("the merge changed or dropped an entry it does not name")
    for kind, name, value in changes:
        if kind == "fields":
            held = entry(document, name) or {}
            if any(merged[name].get(field) != kept for field, kept in held.items() if field not in value):
                raise Stop(f"the merge changed or dropped a field of {name} it does not name")
    return merged


def write(uri, changes, checks, run=gcloud, log=print, dry=False):
    """Merge the changes into the manifest at uri and write them over the generation they were read at; with dry, read,
    merge and check only. With checks["at"], only over that generation, once: another writer in between stops it."""
    seen = []
    names = ", ".join(name for _, name, _ in changes)
    pinned = checks.get("at")
    moved = Stop(f"{uri} changed since it was read (generation {pinned}); nothing was written")
    for attempt in range(1, TRIES + 1):
        at = generation(run, uri) if pinned is None else pinned
        seen.append(at)
        try:
            document = read(run, uri, at)
        except Moved:
            if pinned is not None:
                done_or(moved, uri, changes, names, run, log)
                return
            if attempt < TRIES:
                log(f">> {uri} changed since it was read (generation {at}): reading it again, try {attempt + 1} of {TRIES}")
            continue
        merged = merge(document, changes)
        # A command that arrives twice does its work once: a write that already landed (gcloud's own retry then saw a
        # 412, or the run was repeated) is done, never "someone published meanwhile".
        if merged == document and not dry and pinned is None:
            log(f">> {uri} already holds {names} as written (generation {at}); nothing to write")
            return
        check(document, checks)
        if dry:
            if "preview" in checks:
                with open(checks["preview"], "w") as preview:
                    json.dump(merged, preview, indent=2, allow_nan=False)
                    preview.write("\n")
            log(f">> {uri} reads and merges {', '.join(name for _, name, _ in changes)} (generation {at}); nothing written")
            return
        with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as out:
            json.dump(merged, out, indent=2, allow_nan=False)
            out.write("\n")
        try:
            run("storage", "cp", f"--if-generation-match={at}", "--content-type=application/json",
                f"--cache-control={NO_CACHE}", out.name, uri)
        except RuntimeError as error:
            if not LOST_RACE.search(str(error)):
                raise Stop(f"cannot write {uri}: {error}") from None
            if pinned is not None:
                done_or(moved, uri, changes, names, run, log)
                return
            if attempt < TRIES:
                log(f">> {uri} changed since it was read (generation {at}): reading it again, try {attempt + 1} of {TRIES}")
            continue
        finally:
            os.unlink(out.name)
        log(f">> merged {', '.join(name for _, name, _ in changes)} into {uri} (over generation {at})")
        return
    raise Stop(f"{uri} changed while it was written {TRIES} times (generations {', '.join(map(str, seen))}); "
               "nothing was written: run the publish again")


def done_or(moved, uri, changes, names, run, log):
    """A pinned write that met another generation: done when the manifest now holds this change as written (gcloud's own
    retry told 412 after its first try landed; a command that arrives twice does its work once), else the stop."""
    try:
        at = generation(run, uri)
        document = read(run, uri, at)
    except (Moved, Stop):
        raise moved from None
    if merge(document, changes) != document:
        raise moved
    log(f">> {uri} already holds {names} as written (generation {at}); nothing to write")


def merge_local(src, dst, changes, checks):
    """A dry run's merge: src (missing or empty is {}) merged and checked as a bucket write would be, into dst."""
    try:
        raw = open(src, "rb").read()
    except FileNotFoundError:
        raw = b""
    document = document_of(raw, src)
    check(document, checks)
    merged = merge(document, changes)   # before dst is opened: a merge that stops leaves it as it was
    with open(dst, "w") as out:
        json.dump(merged, out, indent=2, allow_nan=False)
        out.write("\n")


def main(argv=None):
    target, changes, checks, dry = parse(sys.argv[1:] if argv is None else argv)
    try:
        if len(target) == 2:
            merge_local(*target, changes, checks)
        else:
            write(target[0], changes, checks, dry=dry)
    except (Stop, OSError, subprocess.SubprocessError) as error:
        print(f"error: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())

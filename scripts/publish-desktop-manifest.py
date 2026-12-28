#!/usr/bin/env python3
"""Publish one complete Desktop version using a generation-conditional GCS write.

Builds may overlap. A late older build, incomplete platform set, corrupt live
manifest or concurrent writer must fail without replacing the live manifest.
"""
import argparse
import atexit
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

# Python reads compiled files only from a new, empty folder, so what runs is the reviewed source (#5260).
sys.pycache_prefix = tempfile.mkdtemp()
sys.dont_write_bytecode = True
atexit.register(shutil.rmtree, sys.pycache_prefix, True)

# Use the same nine-entry/schema contract as public download verification.
spec = importlib.util.spec_from_file_location("desktop_verification", Path(__file__).with_name("verify-desktop-release.py"))
verification = importlib.util.module_from_spec(spec)
spec.loader.exec_module(verification)
# The one manifest reader and writer of every release (#5434): its reads pinned at a generation, its write over the
# generation read alone (--at), so another writer in between fails this publish closed.
spec = importlib.util.spec_from_file_location("gcs_manifest", Path(__file__).with_name("gcs_manifest.py"))
manifests = importlib.util.module_from_spec(spec)
spec.loader.exec_module(manifests)

PARTS = {
    "macos-intel.json": {"tim-macos", "tim-macos-dmg"},
    "macos-apple-silicon.json": {"tim-macos-arm64", "tim-macos-arm64-dmg"},
    "linux-x64.json": {"tim-linux-x64"},
    "linux-arm64.json": {"tim-linux-arm64"},
    # The installer goes with x64: one x64 program for every PC (installer spec, Decision 4).
    "windows-x64.json": {"tim-windows-x64", "tim-windows-installer"},
    "windows-arm64.json": {"tim-windows-arm64"},
}
INSTALLER = verification.INSTALLER
FILES = dict(zip(verification.KEYS, (
    "Tim-macos.zip", "Tim-macos.dmg", "Tim-macos-arm64.zip",
    "Tim-macos-arm64.dmg", "Tim-linux-x64.AppImage", "Tim-linux-arm64.AppImage",
    "Tim-windows-x64.zip", "Tim-windows-arm64.zip", "Tim-install.exe",
)))
AGAIN = "nothing was published: start a new run; a release goes out as the next version"


def version_tuple(value):
    if not isinstance(value, str) or not re.fullmatch(r"(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)", value):
        raise ValueError(f"invalid Desktop version: {value!r}")
    return tuple(map(int, value.split(".")))


def run(*args):
    """gcloud for the manifest's small calls: bounded well inside the publish job's minutes, so a hung call is reported."""
    return manifests.gcloud(*args, timeout=90)


def read_live(uri, allow_initialize=False):
    """The live manifest and the generation it was read at. Only gcloud's own not-found is an absent manifest, and only
    with --allow-initialize; any other failure, and a manifest that moved before its pinned read, fails closed."""
    if not re.fullmatch(r"gs://[a-z0-9._-]+/[A-Za-z0-9._/-]+", uri) or ".." in uri.split("/"):
        raise ValueError("manifest must be a literal gs://bucket/object path")
    generation = manifests.generation(run, uri)
    if generation == 0:
        if allow_initialize:
            return {}, 0
        raise ValueError(f"{uri} does not exist; initialization requires --allow-initialize")
    try:
        live = manifests.read(run, uri, generation)
    except manifests.Moved:
        raise ValueError(f"{uri} changed since it was read (generation {generation}); nothing was written") from None
    # --allow-initialize starts a manifest that is not there; one that is there, empty, is never reset.
    if not live and allow_initialize:
        raise ValueError(f"{uri} exists but is empty; --allow-initialize only starts a manifest that is not there")
    return live, generation


def require_new_version(version, live, allow_initialize=False):
    requested = version_tuple(version)
    found = False
    for key, entry in live.items():
        # The frozen old keys too: an install that skipped releases may still be on the bridge.
        if not key.startswith(("desktop-", "tim-")):
            continue
        found = True
        if not isinstance(entry, dict):
            raise ValueError(f"{key}: invalid live entry")
        current = entry.get("version")
        if requested <= version_tuple(current):
            raise ValueError(f"{version} is not newer than live {key} {current}; this release is superseded or already published")
    if not found and not allow_initialize:
        raise ValueError("live manifest has no Desktop versions; initialization requires --allow-initialize")


def require_shape(live, allow_initialize=False):
    """The bridge release (1.4.77) put the first tim-* keys beside the desktop-* ones, which stay frozen at it: a
    release goes only onto a manifest the bridge reached, or onto a new one --allow-initialize starts."""
    if any(key.startswith("tim-") for key in live) or (allow_initialize and not live):
        return
    raise ValueError("the live manifest has no tim-* key, so the bridge release has not reached it; nothing writes the "
                     "desktop-* keys again")


def require_installer(entries, version, live=None):
    """The installer's entry names the release that built the file (`built`). With live, the manifest this release goes
    onto, a file an earlier release built is the live one: every older Tim-install.exe carries our signature too, so
    only the live entry says which one is the last (#6348)."""
    entry = entries[INSTALLER]
    built = entry.get("built")
    try:
        newer = version_tuple(built) > version_tuple(version)
    except ValueError:
        raise ValueError(f"{INSTALLER}: built is {built!r}, not the X.Y.Z that built the file") from None
    if newer:
        raise ValueError(f"{INSTALLER}: built {built} is newer than this release, {version}")
    if live is None or built == version:
        return
    last = live.get(INSTALLER)
    if not isinstance(last, dict):
        raise ValueError(f"{INSTALLER}: built by {built}, but the live manifest has none to keep")
    # An entry from before `built` was built by its own version.
    last = dict(last, built=last.get("built", last.get("version")))
    if differs := [f"{field} {entry[field]}, not {last.get(field)}" for field in ("built", "sha256", "size")
                   if entry[field] != last.get(field)]:
        raise ValueError(f"{INSTALLER}: an earlier release's file that is not the live one ({'; '.join(differs)})")


def recorded_line(entries):
    """Each file's name and sha256 as the release's jobs hand them on, `<name>=<sha256>`. A dot follows each character of
    a sum: GitHub may drop an output."""
    return " ".join(f"{FILES[key]}=" + "".join(f"{character}." for character in entry["sha256"])
                    for key, entry in entries.items())


def require_recorded(entries, version, recorded):
    """The manifest names only files the job that made them recorded (#6365)."""
    said = [item.partition("=")[::2] for item in recorded.split()]
    sums = dict(said)
    if not said:
        raise ValueError("no job handed on a sha256: not the ones that made the files, nor preflight for a reused "
                         f"candidate; {AGAIN}")
    for key, entry in entries.items():
        name = FILES[key]
        if not sums.get(name):
            job = ("sign-macos" if key.startswith("tim-macos") else "sign-linux" if key.startswith("tim-linux")
                   else "windows-installer" if key == INSTALLER and entry["built"] != version
                   else "sign-windows (build-windows while Windows signing is off)")
            raise ValueError(f"{job} handed on no sha256 of {name}; {AGAIN}")
        if f"{name}={sums[name]}" != recorded_line({key: entry}):
            raise ValueError(f"{name} is not the file its job recorded: its part has sha256 {entry['sha256']}, "
                             f"the job {sums[name]}; {AGAIN}")
    if len(said) != len(entries):
        names = " ".join(name for name, _ in said)
        raise ValueError(f"the recorded sums do not name each file once: {names}; {AGAIN}")


def require_address(entries, address):
    """Each file is at the address this release wrote it to, promote and every upload alike (#6365)."""
    for key, entry in entries.items():
        right = f"{address}/{FILES[key]}"
        if entry["url"] != right:
            raise ValueError(f"{FILES[key]} is not at the address of this release: its part says {entry['url']!r}, "
                             f"not {right}; {AGAIN}")


def read_parts(directory, version, recorded, address):
    files = {path.name for path in directory.glob("*.json")}
    if files != set(PARTS):
        raise ValueError(f"expected {len(PARTS)} platform manifests; missing={sorted(set(PARTS) - files)}, "
                         f"extra={sorted(files - set(PARTS))}; nothing was published: start a new run; "
                         "a release goes out as the next version")
    entries = {}
    for name, keys in PARTS.items():
        part = json.loads((directory / name).read_text())
        if not isinstance(part, dict) or set(part) != keys:
            raise ValueError(f"{name}: expected exactly {sorted(keys)}")
        entries.update(part)
    verification.entries_for_version(entries, version)
    require_installer(entries, version)
    require_recorded(entries, version, recorded)
    require_address(entries, address)
    return entries


def publish(uri, version, parts, recorded, address, allow_initialize=False):
    entries = read_parts(parts, version, recorded, address)
    live, generation = read_live(uri, allow_initialize)
    require_new_version(version, live, allow_initialize)
    require_shape(live, allow_initialize)
    # Only the live manifest goes without --allow-initialize: another one never held the file that was kept.
    if not allow_initialize:
        require_installer(entries, version, live)
    # Every entry is checked against this read, so the write lands on its generation or not at all.
    manifests.write(uri, [("key", key, entry) for key, entry in entries.items()], {"at": generation}, run=run)
    return dict(live, **entries)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("version")
    parser.add_argument("manifest")
    parser.add_argument("--parts", type=Path)
    parser.add_argument("--address", help="where this release's files are, without a file's name")
    parser.add_argument("--check-only", action="store_true")
    parser.add_argument("--allow-initialize", action="store_true", help="only for an explicitly new scratch manifest")
    args = parser.parse_args(argv)
    if not args.check_only and None in (args.parts, args.address):
        parser.error("publication requires --parts and --address")
    try:
        version_tuple(args.version)
        if args.check_only:
            live, _ = read_live(args.manifest, args.allow_initialize)
            require_new_version(args.version, live, args.allow_initialize)
            require_shape(live, args.allow_initialize)
            print(f"Desktop {args.version} is newer than the live manifest")
        else:
            publish(args.manifest, args.version, args.parts, os.environ.get("FILES_SHA256", ""), args.address,
                    args.allow_initialize)
            print(f"Published all {len(verification.KEYS)} Desktop {args.version} entries to {args.manifest}")
    except (OSError, ValueError, RuntimeError, subprocess.TimeoutExpired) as error:
        print(f"error: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())

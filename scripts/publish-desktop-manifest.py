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
    # The installer is built by the x64 job: one x64 program for every PC (installer spec, Decision 4).
    "windows-x64.json": {"tim-windows-x64", "tim-windows-installer"},
    "windows-arm64.json": {"tim-windows-arm64"},
}
# The bridge release's Harness-shaped packages, on the keys every install from before Tim reads (RELEASE.md, "Tim: the
# bridge release"). Published once, beside PARTS; after it the old keys stay frozen at its version.
BRIDGE_PARTS = {
    "harness-macos-intel.json": {"desktop-macos", "desktop-macos-dmg"},
    "harness-macos-apple-silicon.json": {"desktop-macos-arm64", "desktop-macos-arm64-dmg"},
    "harness-linux-x64.json": {"desktop-linux-x64"},
    "harness-linux-arm64.json": {"desktop-linux-arm64"},
    "harness-windows-x64.json": {"desktop-windows-x64", "desktop-windows-installer"},
    "harness-windows-arm64.json": {"desktop-windows-arm64"},
}


def parts_for(bridge):
    return dict(PARTS, **BRIDGE_PARTS) if bridge else PARTS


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


def require_shape(live, bridge):
    """The old keys are published once, by the bridge, beside the first tim-* keys; never before it, never after."""
    tim_live = any(key.startswith("tim-") for key in live)
    if bridge and tim_live:
        raise ValueError("the bridge is already published (tim-* keys are live) and the desktop-* keys stay frozen: "
                         "release without --bridge")
    if not bridge and not tim_live and any(key.startswith("desktop-") for key in live):
        raise ValueError("installs from before Tim read only the desktop-* keys, so the first release with tim-* keys "
                         "must be the bridge (--bridge)")


UPDATE_PAIR = "desktop-update-pair.yml"
# The run-name desktop-update-pair.yml gives a dispatch with no old_tag: N-1 is then the newest release tag the commit
# contains, the release installs now run. A pair from a hand-picked older N-1 proves another update.
UPDATE_PAIR_TITLE = "Desktop update pair from the newest release"


def gh_api(path):
    result = subprocess.run(["gh", "api", path], capture_output=True, text=True, timeout=60)
    if result.returncode:
        raise RuntimeError("could not ask GitHub for the update pair's runs: "
                           + (result.stderr.strip() or f"gh exited {result.returncode}"))
    return json.loads(result.stdout)


def require_update_pair(repository, sha, api=gh_api):
    """The bridge moves every install from before Tim, so it is released only from a commit whose update pair
    (.github/workflows/desktop-update-pair.yml) passed: that exact commit, found with one call. Returns the run."""
    if not re.fullmatch(r"[0-9a-f]{40}", sha or ""):
        raise ValueError(f"--update-pair takes the release's full commit SHA, not {sha!r}")
    if not re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", repository or ""):
        raise ValueError("GITHUB_REPOSITORY names no owner/repository")
    answer = api(f"repos/{repository}/actions/workflows/{UPDATE_PAIR}/runs?head_sha={sha}&status=success&per_page=10")
    runs = answer.get("workflow_runs") if isinstance(answer, dict) else None
    if not isinstance(runs, list):
        raise ValueError("GitHub's answer about the update pair holds no workflow_runs")
    for found in runs:
        # A dispatch alone: a pull_request run reports the PR head's SHA but runs the base branch's workflow file, so
        # only a dispatch runs the pair as the release commit holds it.
        if (isinstance(found, dict) and found.get("head_sha") == sha and found.get("status") == "completed"
                and found.get("conclusion") == "success" and found.get("path") == f".github/workflows/{UPDATE_PAIR}"
                and found.get("event") == "workflow_dispatch" and found.get("display_title") == UPDATE_PAIR_TITLE):
            return found
    raise ValueError(f"no successful {UPDATE_PAIR} run for {sha} titled {UPDATE_PAIR_TITLE!r}: the bridge moves every "
                     "install from before Tim, so it is released only from a commit whose update pair passed from the "
                     "newest release; dispatch it on this commit with no old_tag first")


def read_parts(directory, version, bridge=False):
    expected = parts_for(bridge)
    files = {path.name for path in directory.glob("*.json")}
    if files != set(expected):
        raise ValueError(f"expected {len(expected)} platform manifests; missing={sorted(set(expected) - files)}, "
                         f"extra={sorted(files - set(expected))}")
    entries = {}
    for name, keys in expected.items():
        part = json.loads((directory / name).read_text())
        if not isinstance(part, dict) or set(part) != keys:
            raise ValueError(f"{name}: expected exactly {sorted(keys)}")
        entries.update(part)
    verification.entries_for_version(entries, version, verification.keys_for(bridge))
    return entries


def publish(uri, version, parts, allow_initialize=False, bridge=False):
    entries = read_parts(parts, version, bridge)
    live, generation = read_live(uri, allow_initialize)
    require_new_version(version, live, allow_initialize)
    require_shape(live, bridge)
    # Every entry, and the bridge's shape, is checked against this read, so the write lands on its generation or not
    # at all.
    manifests.write(uri, [("key", key, entry) for key, entry in entries.items()], {"at": generation}, run=run)
    return dict(live, **entries)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("version")
    parser.add_argument("manifest")
    parser.add_argument("--parts", type=Path)
    parser.add_argument("--check-only", action="store_true")
    parser.add_argument("--allow-initialize", action="store_true", help="only for an explicitly new scratch manifest")
    parser.add_argument("--bridge", action="store_true", help="the bridge release: Tim's keys and, once, the old ones")
    parser.add_argument("--update-pair", metavar="SHA",
                        help="with --bridge --check-only: the release commit, which a passed update pair must name")
    # A candidate (--prepare) writes only under harness/desktop-candidates/, never a live key: the update pair guards
    # the step that can't be undone, the bridge's own publication, which promotes or builds from the merge commit.
    parser.add_argument("--candidate", action="store_true",
                        help="with --bridge --check-only: the check before a candidate, which asks for no update pair")
    args = parser.parse_args(argv)
    if not args.check_only and args.parts is None:
        parser.error("publication requires --parts")
    if args.candidate and not args.check_only:
        parser.error("--candidate is only a check: a publication always writes the live manifest")
    if args.check_only and args.bridge and not args.update_pair and not args.candidate:
        parser.error("--bridge --check-only needs --update-pair <the release commit>, or --candidate")
    try:
        version_tuple(args.version)
        if args.check_only:
            live, _ = read_live(args.manifest, args.allow_initialize)
            require_new_version(args.version, live, args.allow_initialize)
            require_shape(live, args.bridge)
            if args.bridge and args.candidate and not args.update_pair:
                print("The bridge's check before a candidate: no update pair asked, as a candidate writes no live key")
            elif args.bridge:
                passed = require_update_pair(os.environ.get("GITHUB_REPOSITORY", ""), args.update_pair)
                print(f"The update pair passed for {args.update_pair}: run {passed.get('id')} "
                      f"({passed.get('display_title')}), {passed.get('html_url')}")
            print(f"Desktop {args.version} is newer than the live manifest")
        else:
            publish(args.manifest, args.version, args.parts, args.allow_initialize, args.bridge)
            print(f"Published all {len(verification.keys_for(args.bridge))} Desktop {args.version} entries to {args.manifest}")
    except (OSError, ValueError, RuntimeError, subprocess.TimeoutExpired) as error:
        print(f"error: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())

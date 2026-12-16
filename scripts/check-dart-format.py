#!/usr/bin/env python3
"""Check that a pull request's added or changed Dart files in one app are formatted (#5405).

Run from the checkout's root after the app's `pub get`:
`CI_PLAN_PATH=<plan job's ci-plan.json> python3 -I scripts/check-dart-format.py desktop`. The changed paths are the plan
job's record (scripts/ci-plan.py), the one list CI keeps of them. A change to what decides the formatting checks every
Dart file of the app (FORMATTER_INPUTS). dart format takes each file's language version from the nearest package config
above it, which pub get writes; it runs from the app's folder so its output names files as the fix command does."""
import argparse
from fnmatch import fnmatchcase
import json
import os
from pathlib import Path
import shlex
import subprocess
import sys
import time

APPS = ("desktop", "mobile")
# Generated files are their generator's to format; the web app is no longer maintained (AGENTS.md).
SKIPPED = ("desktop/lib/web/", "desktop/test/web/")
# What decides how an app's Dart files format: the pinned Flutter (ci.yml reads FLUTTER_VERSION from
# release-desktop.yml), each package's language version (its pubspec.yaml), the formatter's options
# (analysis_options.yaml) and this check. A change to one can reformat lines no pull request touched, and the next pull
# request to change those files would fail on them; so it checks every Dart file of the app. fnmatch's * crosses folders.
FORMATTER_INPUTS = (".github/workflows/release-desktop.yml", "scripts/check-dart-format.py", "{app}/pubspec.yaml",
                    "{app}/*/pubspec.yaml", "{app}/analysis_options.yaml", "{app}/*/analysis_options.yaml")
# The events ci-plan.py plans (ci.yml's triggers): only a pull request's record has changed paths to check.
EVENTS = ("pull_request", "merge_group", "workflow_dispatch", "workflow_call")
# The whole of desktop/ formats in about 8 s on a Mac Studio.
TIMEOUT = 300
# Files per dart format call: no argument list comes near the OS's limit.
BATCH = 500


def read_plan():
    """The plan job's record: its event and changed paths. Anything else fails in one line: the check never passes on a
    plan it cannot read."""
    location = os.environ.get("CI_PLAN_PATH")
    if not location:
        sys.exit("check-dart-format: CI_PLAN_PATH is not set: it names the plan job's record of the changed paths.")
    try:
        plan = json.loads(Path(location).read_text())
    except (OSError, ValueError) as error:
        sys.exit(f"check-dart-format: cannot read CI_PLAN_PATH {location}: {error}")
    if (not isinstance(plan, dict) or plan.get("kind") != "ci-plan" or plan.get("event") not in EVENTS
            or not isinstance(plan.get("paths"), list) or not all(isinstance(path, str) for path in plan["paths"])):
        sys.exit(f"check-dart-format: CI_PLAN_PATH {location} is not a ci-plan of a known event with a list of "
                 "changed paths.")
    return plan.get("event"), plan["paths"]


def tracked_files(app):
    """Every file of the app in the checkout."""
    listed = subprocess.run(["git", "ls-files", "-z", "--", app], check=True, stdout=subprocess.PIPE, text=True,
                            timeout=60)
    return [path for path in listed.stdout.split("\0") if path]


def dart_files(paths, app):
    """The app's Dart files among the paths, relative to its folder, and the symlinks among them. A deleted file is not
    in the checkout; a symlink, the file's own or a folder's on its way, may point outside the app."""
    prefix = f"{app}/"
    root = os.path.realpath(app)
    files, links = [], []
    for path in paths:
        if (path.startswith(prefix) and path.endswith(".dart") and not path.endswith(".g.dart")
                and not path.startswith(SKIPPED)):
            if os.path.islink(path) or not os.path.realpath(path).startswith(root + os.sep):
                links.append(path)
            elif os.path.isfile(path):
                files.append(path[len(prefix):])
    return files, links


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("app", choices=APPS)
    app = parser.parse_args().app
    event, paths = read_plan()
    subprocess.run(["dart", "--version"], check=True, timeout=60)
    if event != "pull_request":
        print("This run records no changed paths: format not checked.")
        return 0
    inputs = [path for path in paths if any(fnmatchcase(path, pattern.format(app=app)) for pattern in FORMATTER_INPUTS)]
    if inputs:
        print(f"{', '.join(inputs)} changed: checking every Dart file in {app}/.")
        paths = tracked_files(app)
    files, links = dart_files(paths, app)
    print("".join(f"{path}: skipped (symlink)\n" for path in links), end="")
    if not files:
        print(f"No changed Dart files in {app}/: nothing to check.")
        return 0
    print(f"Checking {len(files)} {'' if inputs else 'changed '}Dart files in {app}/.", flush=True)
    start = time.monotonic()
    unformatted, failed = [], False
    # Every batch runs, so one failure still lists every unformatted file.
    for at in range(0, len(files), BATCH):
        run = subprocess.run(["dart", "format", "--output=none", "--set-exit-if-changed", "--", *files[at:at + BATCH]],
                             cwd=app, stdout=subprocess.PIPE, text=True, timeout=TIMEOUT)
        print(run.stdout, end="")
        changed = [line[len("Changed "):] for line in run.stdout.splitlines() if line.startswith("Changed ")]
        unformatted += changed
        if run.returncode and not (run.returncode == 1 and changed):
            print(f"dart format failed with exit code {run.returncode}.")
            failed = True
    print(f"dart format took {time.monotonic() - start:.1f} s.")
    if unformatted:
        print(f"Not formatted ({len(unformatted)} of {len(files)}):")
        print("".join(f"  {app}/{path}\n" for path in unformatted), end="")
        print(f"Format them with:\n  (cd {app} && dart format {shlex.join(unformatted)})")
    return 1 if unformatted or failed else 0


if __name__ == "__main__":
    sys.exit(main())

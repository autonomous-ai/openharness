#!/usr/bin/env python3
"""Check that a pull request's added or changed Dart files in one app are formatted (#5405).

Run from the checkout's root after the app's `pub get`: `python3 -I scripts/check-dart-format.py desktop`. The changed
paths are the plan job's record (CI_PLAN_PATH, scripts/ci-plan.py), the one list CI keeps of them. dart format runs from
the app's folder, where each file's language version comes from the package's package_config.json, as on a builder's
machine."""
import argparse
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
# The whole of desktop/ formats in about 8 s on a Mac Studio.
TIMEOUT = 300


def changed_dart_files(paths, app):
    """The app's added or changed Dart files, relative to its folder: a deleted file is not in the checkout."""
    prefix = f"{app}/"
    return [path[len(prefix):] for path in paths
            if path.startswith(prefix) and path.endswith(".dart") and not path.endswith(".g.dart")
            and not path.startswith(SKIPPED) and os.path.isfile(path)]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("app", choices=APPS)
    app = parser.parse_args().app
    subprocess.run(["dart", "--version"], check=True, timeout=60)
    files = changed_dart_files(json.loads(Path(os.environ["CI_PLAN_PATH"]).read_text())["paths"], app)
    if not files:
        print(f"No changed Dart files in {app}/: nothing to check.")
        return 0
    print(f"Checking {len(files)} changed Dart files in {app}/.", flush=True)
    start = time.monotonic()
    run = subprocess.run(["dart", "format", "--output=none", "--set-exit-if-changed", "--", *files], cwd=app,
                         stdout=subprocess.PIPE, text=True, timeout=TIMEOUT)
    print(run.stdout, end="")
    print(f"dart format took {time.monotonic() - start:.1f} s.")
    unformatted = [line[len("Changed "):] for line in run.stdout.splitlines() if line.startswith("Changed ")]
    if run.returncode == 1 and unformatted:
        print(f"Not formatted ({len(unformatted)} of {len(files)}):")
        print("".join(f"  {app}/{path}\n" for path in unformatted), end="")
        print(f"Format them with:\n  (cd {app} && dart format {shlex.join(unformatted)})")
        return 1
    if run.returncode:
        print(f"dart format failed with exit code {run.returncode}.")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())

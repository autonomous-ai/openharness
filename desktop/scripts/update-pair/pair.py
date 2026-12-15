#!/usr/bin/env python3
"""The shared parts of the update-pair check (README.md): the versions, the bridge's Windows zip and the manifest.

  pair.py versions <vX.Y.Z_desktop>                      prints `old=X.Y.Z` and `new=X.Y.(Z+1)`, one a line
  pair.py harness-zip <Tim zip> <out zip>                the bridge's Windows zip: Tim.exe and Tim.ico named Harness
  pair.py manifest <os> <arch> <version> <file> <serve folder> <base url> [<signature file>]
  pair.py seed-state <state.json> <token>                puts the run's marker among the app's settings
  pair.py state-keys <state.json> <out>                  writes the names of the settings there now, one a line
  pair.py check-state <state.json> <token> <names file>  the marker and every name in <names file> are still there

`manifest` copies <file> to <serve folder>/<version>/<its name> and writes <serve folder>/metadata.json, which offers it
on the old desktop-* keys alone: the keys an install from before Tim reads (RELEASE.md, "Tim: the bridge release").
Linux's entry carries the Tauri signature the old updater checks, so <signature file> is required there.

The state commands read the app's settings, `desktop-app-v2/state.json` in Harness's data folder (HarnessFileStore:
`{"version": 1, "values": {...}}`), to show they carry over the update and the move. They print names, never a value.
Standard library only; run as `python3 -I`.
"""
import hashlib
import json
import re
import shutil
import sys
import zipfile
from pathlib import Path

VERSION = re.compile(r"(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)")
TAG = re.compile(r"v((?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*))_desktop")
# What each old updater reads (desktop_updater.dart before Tim, `_otaKeys`), most preferred first. Apple Silicon reads
# the arm64 build and the Intel one, as the bridge publishes both; here both name the one build this run made.
KEYS = {
    ("macos", "arm64"): ("desktop-macos-arm64", "desktop-macos"),
    ("macos", "x64"): ("desktop-macos",),
    ("linux", "x64"): ("desktop-linux-x64",),
    ("linux", "arm64"): ("desktop-linux-arm64",),
    ("windows", "x64"): ("desktop-windows-x64",),
    ("windows", "arm64"): ("desktop-windows-arm64",),
}
# The only root names an old Windows updater takes. upload-desktop-windows.sh --bridge renames the same two.
HARNESS_ROOT = {"Tim.exe": "Harness.exe", "Tim.ico": "Harness.ico"}


class Refused(Exception):
    pass


def versions(tag):
    """The release a tag names, and the next patch: what the pair builds as N-1 and N."""
    match = TAG.fullmatch(tag)
    if not match:
        raise Refused(f"{tag!r} is not a desktop release tag, vX.Y.Z_desktop")
    old = match.group(1)
    major, minor, patch = (int(part) for part in old.split("."))
    return old, f"{major}.{minor}.{patch + 1}"


def harness_zip(source, target):
    """[source], Tim's Windows zip, again with its launcher and icon named as before Tim; every other entry as it is."""
    with zipfile.ZipFile(source) as tim:
        names = [info.filename for info in tim.infolist()]
        missing = [name for name in HARNESS_ROOT if name not in names]
        if missing:
            raise Refused(f"{source} has no {', '.join(missing)} at its root")
        taken = [name for name in HARNESS_ROOT.values() if name in names]
        if taken:
            raise Refused(f"{source} already holds {', '.join(taken)}")
        with zipfile.ZipFile(target, "w") as harness:
            for info in tim.infolist():
                data = tim.read(info)
                info.filename = HARNESS_ROOT.get(info.filename, info.filename)
                harness.writestr(info, data, compress_type=info.compress_type)


def sha256(path):
    digest = hashlib.sha256()
    with open(path, "rb") as file:
        for block in iter(lambda: file.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def manifest(os_name, arch, version, file, serve, base_url, signature=None):
    """Serves [file] as [version] on this OS's old keys; returns the manifest it wrote."""
    keys = KEYS.get((os_name, arch))
    if keys is None:
        raise Refused(f"no old keys for {os_name} {arch}")
    if not VERSION.fullmatch(version):
        raise Refused(f"{version!r} is not X.Y.Z")
    if not re.fullmatch(r"http://127\.0\.0\.1:[0-9]{1,5}", base_url):
        raise Refused(f"{base_url!r} is not http://127.0.0.1:<port>: the pair never asks anything but this computer")
    if (os_name == "linux") != (signature is not None):
        raise Refused("a signature goes with Linux's entry, and only there")
    source = Path(file)
    folder = Path(serve) / version
    folder.mkdir(parents=True, exist_ok=True)
    served = folder / source.name
    shutil.copyfile(source, served)
    entry = {"version": version, "url": f"{base_url}/{version}/{source.name}", "sha256": sha256(served),
             "size": served.stat().st_size}
    if signature is not None:
        text = Path(signature).read_text().strip()
        if not text:
            raise Refused(f"{signature} is empty")
        entry["signature"] = text
    document = {key: dict(entry) for key in keys}
    (Path(serve) / "metadata.json").write_text(json.dumps(document, indent=2, sort_keys=True) + "\n")
    return document


MARKER = "update-pair-marker"
STATE_VERSION = 1


def read_state(path):
    """The settings in [path], by name; refused unless HarnessFileStore wrote them."""
    try:
        document = json.loads(Path(path).read_text(encoding="utf-8"))
    except json.JSONDecodeError as error:
        raise Refused(f"{path} is not JSON ({error.msg})") from None
    if not isinstance(document, dict) or document.get("version") != STATE_VERSION or \
            not isinstance(document.get("values"), dict):
        raise Refused(f"{path} is not a version {STATE_VERSION} settings file")
    return document["values"]


def seed_state(path, token):
    """[token] under MARKER, beside whatever settings [path] already holds; private, as the app keeps the file."""
    path = Path(path)
    values = read_state(path) if path.exists() else {}
    values[MARKER] = token
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    temporary = path.with_name(path.name + ".update-pair")
    temporary.write_text(json.dumps({"version": STATE_VERSION, "values": values}, indent=2) + "\n", encoding="utf-8")
    temporary.chmod(0o600)
    temporary.replace(path)


def state_keys(path, out):
    Path(out).write_text("".join(f"{name}\n" for name in sorted(read_state(path))), encoding="utf-8")


def check_state(path, token, names_file):
    """Refused unless [path] still holds MARKER as [token] and every setting named in [names_file]."""
    values = read_state(path)
    if values.get(MARKER) != token:
        raise Refused(f"{path} lost the run's marker: the settings did not carry over")
    names = [line for line in Path(names_file).read_text(encoding="utf-8").splitlines() if line]
    missing = sorted(set(names) - set(values))
    if missing:
        raise Refused(f"{path} lost {len(missing)} of {len(names)} settings: {', '.join(missing)}")
    return len(names)


def main(argv):
    try:
        if len(argv) == 3 and argv[0] == "seed-state":
            seed_state(argv[1], argv[2])
            print(f"pair: {argv[1]} holds the run's marker")
        elif len(argv) == 3 and argv[0] == "state-keys":
            state_keys(argv[1], argv[2])
        elif len(argv) == 4 and argv[0] == "check-state":
            kept = check_state(*argv[1:])
            print(f"pair: {argv[1]} kept the run's marker and all {kept} settings")
        elif len(argv) == 2 and argv[0] == "versions":
            old, new = versions(argv[1])
            print(f"old={old}\nnew={new}")
        elif len(argv) == 3 and argv[0] == "harness-zip":
            harness_zip(argv[1], argv[2])
            print(f"pair: {argv[2]} is {argv[1]} with Harness.exe and Harness.ico")
        elif len(argv) in (7, 8) and argv[0] == "manifest":
            document = manifest(*argv[1:])
            entry = next(iter(document.values()))
            print(f"pair: {', '.join(document)} offer {entry['version']} ({entry['size']} bytes) at {entry['url']}")
        else:
            print(__doc__.split("\n\n")[1], file=sys.stderr)
            return 2
    except (Refused, OSError, zipfile.BadZipFile) as error:
        print(f"pair: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

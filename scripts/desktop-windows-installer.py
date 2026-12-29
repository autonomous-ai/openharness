#!/usr/bin/env python3
"""Decide whether a Desktop release keeps the last signed Tim-install.exe or makes a new one (#6348).

Windows' reputation gathers per file, so a new file each release always starts as one Windows has never seen. The
program carries no app: while nothing that goes into it changed, the release publishes the last file again, byte for
byte. release-desktop.yml's windows-installer job runs this on Windows, for Get-AuthenticodeSignature. It only reads:
the live manifest, the file it names, and this repository's trees.

A last file that is not as its release left it stops the release. A new file by hand is a raised `version` in
installer/Cargo.toml: that is a change of the program, and the program is compared before the file is looked at.
"""
import argparse
import atexit
from dataclasses import dataclass
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time

# Python reads compiled files only from a new, empty folder, so what runs is the reviewed source (#5260).
sys.pycache_prefix = tempfile.mkdtemp()
sys.dont_write_bytecode = True
atexit.register(shutil.rmtree, sys.pycache_prefix, True)

KEY = "tim-windows-installer"
KEPT = Path("kept-installer/Tim-install.exe")
VERSION = re.compile(r"(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)")
# What goes into the program: its crate, and the icon its build script takes from the app. The build step itself is in
# release-desktop.yml, where a test holds it as it is.
SOURCES = ("installer", "desktop/windows/runner/resources/app_icon.ico")
TESTS = "installer/tests/"
# curl's exit codes for a connection lost, not an answer: verify-desktop-release.py's.
CONNECTION_DROPPED = frozenset({7, 18, 35, 52, 55, 56})
DOWNLOAD_TRIES = 3
RETRY_PAUSE_SECONDS = 2
# Reads only. The path comes from the environment, so it is never text PowerShell runs.
SIGNATURE = """
$ErrorActionPreference = 'Stop'
$signature = Get-AuthenticodeSignature -LiteralPath $env:INSTALLER
$signer = if ($signature.SignerCertificate) { $signature.SignerCertificate.GetNameInfo('SimpleName', $false) } else { '' }
$about = (Get-Item -LiteralPath $env:INSTALLER).VersionInfo
@{ status = [string]$signature.Status; signer = $signer; timestamped = [bool]$signature.TimeStamperCertificate
  version = [string]$about.ProductVersion; name = [string]$about.InternalName } |
  ConvertTo-Json -Compress -EscapeHandling EscapeNonAscii
"""


class Stop(RuntimeError):
    """The release cannot go on: what it asked did not answer, or the last file is not as its release left it."""


@dataclass
class Choice:
    keep: bool
    why: str
    built: str = ""
    sha256: str = ""


def run_git(*args, cwd=None):
    return subprocess.run(["git", *args], cwd=cwd, capture_output=True, timeout=120)


def answer(git, *args):
    done = git(*args)
    if done.returncode:
        raise Stop(f"git {args[0]} failed: {done.stderr.decode(errors='replace').strip()}")
    return done.stdout


def sources(git, commit):
    """{path: "mode type object"} of what goes into the program at commit: trees alone, as the checkout has no blobs."""
    listed = answer(git, "ls-tree", "-r", "-z", "--full-tree", commit, *SOURCES).decode(errors="replace")
    entries = (entry.split("\t", 1) for entry in listed.split("\0") if entry)
    return {path: objects for objects, path in entries if not path.startswith(TESTS)}


def changed(git, tag):
    """The paths of the program that differ between the release tag and this checkout's commit."""
    now = sources(git, "HEAD")
    for source in SOURCES:
        # Moved away, it would compare nothing with nothing, and every later change would be missed.
        if not any(path == source or path.startswith(source + "/") for path in now):
            raise Stop(f"this commit has no {source}, which goes into the program")
    answer(git, "fetch", "--quiet", "--depth=1", "--no-tags", "--filter=blob:none", "origin", f"refs/tags/{tag}")
    then = sources(git, "FETCH_HEAD")
    return sorted(path for path in now.keys() | then.keys() if now.get(path) != then.get(path))


def choose(path, *, signing, publisher, live, download, signature, git=run_git):
    """The choice; a kept file is then at path. live, download, signature and git are the outside, as main gives them."""
    if signing != "required":
        return Choice(False, "Windows signing is off")
    manifest = live()
    if not isinstance(manifest, dict):
        raise Stop("the live manifest is not a JSON object")
    if KEY not in manifest:
        return Choice(False, "the live manifest has no Tim-install.exe")
    entry = manifest[KEY]
    if not isinstance(entry, dict):
        raise Stop(f"the live manifest's {KEY} is not an entry")
    version = entry.get("version")
    # An entry from before this field (1.5.1's and older) was built by its own version.
    built = entry.get("built", version)
    for name, value in (("version", version), ("built", built)):
        if not isinstance(value, str) or not VERSION.fullmatch(value):
            raise Stop(f"the live manifest's {KEY} has {name} {value!r}, not X.Y.Z")

    # Compared with the release that built the file, not the last one: a change never slips by over several releases.
    tag = f"v{built}_desktop"
    found = git("ls-remote", "--exit-code", "origin", f"refs/tags/{tag}")
    # 2 is git's answer for no such tag; any other failure is no answer.
    if found.returncode == 2:
        print(f"::warning title=Tim-install.exe::no tag {tag}, the release that built the last file: a new one is made")
        return Choice(False, f"there is no tag {tag}, the release that built the last file")
    if found.returncode:
        raise Stop(f"git ls-remote failed: {found.stderr.decode(errors='replace').strip()}")
    if paths := changed(git, tag):
        more = f" and {len(paths) - 3} more" if len(paths) > 3 else ""
        return Choice(False, f"changed since {built}, which built the last file: {', '.join(paths[:3])}{more}")

    url = f"https://cdn.autonomous.ai/harness/desktop/{version}/Tim-install.exe"
    size, sha256 = entry.get("size"), entry.get("sha256")
    if entry.get("url") != url:
        raise Stop(f"the live manifest's {KEY} url is {entry.get('url')!r}, not {url}")
    if type(size) is not int or size <= 0:
        raise Stop(f"the live manifest's {KEY} has size {size!r}")
    download(url, size, path)
    data = path.read_bytes()
    if len(data) != size:
        raise Stop(f"{url} is {len(data)} bytes, not the {size} of the live manifest")
    if hashlib.sha256(data).hexdigest() != sha256:
        raise Stop(f"{url} has sha256 {hashlib.sha256(data).hexdigest()}, not the live manifest's {sha256}")
    if data[:2] != b"MZ":
        raise Stop(f"{url} is not a Windows program")

    signed = signature(path)
    if not isinstance(signed, dict) or signed.get("status") != "Valid":
        raise Stop(f"{url} has no valid signature: {signed.get('status') if isinstance(signed, dict) else signed!r}")
    if signed.get("timestamped") is not True:
        raise Stop(f"{url} has a signature with no timestamp, which ends with its certificate")
    if signed.get("signer") != publisher:
        return Choice(False, f"the last file is signed by {signed.get('signer')!r}, and this release signs as {publisher!r}")
    # installer/build.rs writes both into the program, so the signature covers them.
    if (signed.get("name"), signed.get("version")) != ("harness-install", built):
        raise Stop(f"{url} says it is {signed.get('name')!r} {signed.get('version')!r}, not the harness-install {built} "
                   "of the live manifest")
    return Choice(True, f"nothing that goes into it changed since {built}, which built it", built, sha256)


def fetch(url, limit, path):
    """url's file in path, bounded in size and time. A lost connection is tried again; an answer or a timeout is not."""
    for attempt in range(1, DOWNLOAD_TRIES + 1):
        done = subprocess.run(
            ["curl", "--fail", "--silent", "--show-error", "--proto", "=https", "--connect-timeout", "15",
             "--max-time", "60", "--max-filesize", str(limit), "--output", str(path), "--url", url],
            capture_output=True, timeout=75)
        if done.returncode == 0:
            return
        if done.returncode not in CONNECTION_DROPPED or attempt == DOWNLOAD_TRIES:
            raise Stop(f"{url} cannot be read: {done.stderr.decode(errors='replace').strip()}")
        time.sleep(attempt * RETRY_PAUSE_SECONDS)


def authenticode(path):
    """Windows' own answer about path: its signature {status, signer, timestamped} and its properties {version, name}."""
    done = subprocess.run(["pwsh", "-NoProfile", "-NonInteractive", "-Command", SIGNATURE], capture_output=True,
                          env=dict(os.environ, INSTALLER=str(path)), timeout=120)
    if done.returncode:
        raise Stop(f"PowerShell cannot check the signature: {done.stderr.decode(errors='replace').strip()}")
    return json.loads(done.stdout)


def append(variable, text):
    if destination := os.environ.get(variable):
        with open(destination, "a", encoding="utf-8", newline="\n") as stream:
            stream.write(text)


def main(argv=None):
    argparse.ArgumentParser(description=__doc__).parse_args(argv)
    try:
        # Windows may still hold a file it has just checked: that never fails a choice already made.
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as folder:
            path = Path(folder) / "Tim-install.exe"

            def live():
                manifest = Path(folder) / "metadata.json"
                # Always the live manifest, also when the run writes another one: the file people have is the one kept.
                fetch(f"https://storage.googleapis.com/{os.environ['GCS_BUCKET']}/harness/desktop/metadata.json",
                      1 << 20, manifest)
                return json.loads(manifest.read_text(encoding="utf-8"))

            choice = choose(path, signing=os.environ.get("WINDOWS_SIGNING"), publisher=os.environ["PUBLISHER"], live=live,
                            download=fetch, signature=authenticode)
            if choice.keep:
                KEPT.parent.mkdir(exist_ok=True)
                shutil.copyfile(path, KEPT)
    except (OSError, KeyError, ValueError, RuntimeError, subprocess.SubprocessError) as error:
        print(f"error: {error}\nNothing was uploaded: rerun the failed job if the network failed. To make a new Tim-install.exe "
              "instead, raise `version` in installer/Cargo.toml and in its Cargo.lock line.", file=sys.stderr)
        return 1
    # A dot after each character, as sign-windows writes its sums: upload-desktop-windows.sh reads one form.
    dotted = "".join(f"{character}." for character in choice.sha256)
    append("GITHUB_OUTPUT", f"keep={str(choice.keep).lower()}\nbuilt={choice.built}\nsha256={dotted}\n")
    said = f"Tim-install.exe: {'keep' if choice.keep else 'new'}, {choice.why}"
    if choice.keep:
        said += f"; sha256 {choice.sha256}"
    print(said)
    append("GITHUB_STEP_SUMMARY", said + "\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())

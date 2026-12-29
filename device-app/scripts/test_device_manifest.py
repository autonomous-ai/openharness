"""The release rules (device-manifest.py) against temp folders, temp Git repositories, a fake gcloud and a file server on
127.0.0.1. Nothing reaches a bucket, a CDN or GitHub."""
import functools
import hashlib
from http.server import BaseHTTPRequestHandler, SimpleHTTPRequestHandler, ThreadingHTTPServer
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest import mock

SCRIPT = Path(__file__).resolve().parent / "device-manifest.py"
spec = importlib.util.spec_from_file_location("device_manifest", SCRIPT)
rules = importlib.util.module_from_spec(spec)
spec.loader.exec_module(rules)

# The fixed places, written out here so a change to the script's constants fails a test.
BUCKET = "gs://s3-autonomous-upgrade-3/harness/device"
LIVE = f"{BUCKET}/metadata.json"
CDN = "https://cdn.autonomous.ai/harness/device"
ORIGIN_MANIFEST = "https://storage.googleapis.com/s3-autonomous-upgrade-3/harness/device/metadata.json"
FILES = ("Harness-Device.dmg", "Harness-Device.app.tar.gz", "Harness-Device.app.tar.gz.sig")
# Each build job's files: macOS's three, Windows' two installers and an AppImage per Linux arch, each beside its .sig.
PARTS = {
    "macos": FILES,
    "windows": ("Harness-Device-windows-x64-setup.exe", "Harness-Device-windows-x64-setup.exe.sig",
                "Harness-Device-windows-arm64-setup.exe", "Harness-Device-windows-arm64-setup.exe.sig"),
    "linux-x64": ("Harness-Device-linux-x64.AppImage", "Harness-Device-linux-x64.AppImage.sig"),
    "linux-arm64": ("Harness-Device-linux-arm64.AppImage", "Harness-Device-linux-arm64.AppImage.sig"),
}
ALL = tuple(PARTS)
ALL_FILES = tuple(name for part in ALL for name in PARTS[part])
# Tauri's key of each Windows and Linux update, then the installer key Desktop and the website read, and the file both
# name.
UPDATES = {
    "windows-x86_64": ("device-windows-x64-exe", "Harness-Device-windows-x64-setup.exe"),
    "windows-aarch64": ("device-windows-arm64-exe", "Harness-Device-windows-arm64-setup.exe"),
    "linux-x86_64": ("device-linux-x64-appimage", "Harness-Device-linux-x64.AppImage"),
    "linux-aarch64": ("device-linux-arm64-appimage", "Harness-Device-linux-arm64.AppImage"),
}
# The one-line Linux installer, which a release of every platform uploads beside the manifest.
INSTALLER = Path(__file__).resolve().parents[2] / "website" / "scripts" / "device-install.sh"
INSTALLER_URI = f"{BUCKET}/install.sh"
PUB_DATE = "2026-11-16T10:00:00Z"
DMG, ARCHIVE, SIGNATURE = b"dmg bytes", b"archive bytes", "c2lnbmF0dXJl"
GIT = ["git", "-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "-c", "maintenance.auto=false",
       "-c", "commit.gpgsign=false"]

# A bucket in a folder: objects are files under objects/, their generations in generations.json, every call a line of
# calls.jsonl. fail.json ({"when": [...], "stderr": "..."}) fails the calls whose arguments hold every "when" string.
GCLOUD = r'''#!/usr/bin/env python3
import json, os, shutil, sys
from pathlib import Path

state = Path(os.environ["FAKE_GCLOUD"])
args = sys.argv[1:]
with open(state / "calls.jsonl", "a") as log:
    log.write(json.dumps(args) + "\n")
fail = state / "fail.json"
if fail.exists():
    rule = json.loads(fail.read_text())
    if all(text in args for text in rule["when"]):
        sys.exit(rule["stderr"])
generations = json.loads((state / "generations.json").read_text())


def stored(uri):
    return state / "objects" / uri.removeprefix("gs://")


def missing(uri):
    sys.exit(f"ERROR: (gcloud.storage) {uri} not found: 404.")


if args[:3] == ["storage", "objects", "describe"]:
    if args[3] not in generations:
        missing(args[3])
    print(json.dumps({"name": args[3], "generation": str(generations[args[3]])}))
elif args[:2] == ["storage", "cat"]:
    uri, _, generation = args[2].partition("#")
    if generations.get(uri) != int(generation):
        missing(args[2])
    sys.stdout.write(stored(uri).read_text())
elif args[:2] == ["storage", "cp"]:
    source, target = [arg for arg in args[2:] if not arg.startswith("--")]
    match = [arg.split("=", 1)[1] for arg in args if arg.startswith("--if-generation-match=")]
    if source.startswith("gs://"):
        if source not in generations:
            missing(source)
        shutil.copyfile(stored(source), target)
    elif "--no-clobber" in args and target in generations:
        print(f"Skipping existing destination item (no-clobber): {target}", file=sys.stderr)
    elif match and int(match[0]) != generations.get(target, 0):
        sys.exit("ERROR: (gcloud.storage.cp) HTTPError 412: At least one of the pre-conditions did not hold.")
    else:
        stored(target).parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, stored(target))
        generations[target] = generations.get(target, 0) + 1
        (state / "generations.json").write_text(json.dumps(generations))
else:
    sys.exit(f"unexpected gcloud arguments: {args!r}")
'''


def make_build(folder, parts=("macos",)):
    """The files of the parts named, as their build jobs leave them: macOS's three by default."""
    folder.mkdir(parents=True)
    macos = dict(zip(FILES, (DMG, ARCHIVE, (SIGNATURE + "\n").encode())))
    for name in (name for part in parts for name in PARTS[part]):
        # Every other file's bytes are its own, so a manifest that names one for another shows.
        (folder / name).write_bytes(macos.get(name, f"{name} bytes\n".encode()))
    return folder


def flip(path):
    """Change one byte, keeping the size."""
    data = bytearray(path.read_bytes())
    data[0] ^= 1
    path.write_bytes(bytes(data))


def run(*args, cwd=None):
    return subprocess.run([sys.executable, str(SCRIPT), *map(str, args)], capture_output=True, text=True,
                          timeout=60, cwd=cwd)


def refused(test, result):
    test.assertEqual(result.returncode, 1, result.stdout + result.stderr)
    test.assertEqual(len(result.stderr.splitlines()), 1, result.stderr)
    test.assertTrue(result.stderr.startswith("ERROR "), result.stderr)


def git(repo, *args):
    return subprocess.run([*GIT, "-C", str(repo), *args], check=True, capture_output=True, text=True,
                          timeout=30).stdout.strip()


def commit(repo, message):
    git(repo, "commit", "-q", "--allow-empty", "-m", message)
    return git(repo, "rev-parse", "HEAD")


class TempTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        environment = mock.patch.dict(os.environ)
        environment.start()
        self.addCleanup(environment.stop)
        for name in ("GIT_DIR", "GIT_WORK_TREE"):
            os.environ.pop(name, None)


class VersionTests(TempTest):
    def test_next_version(self):
        ignored = ["v9.9.9_desktop", "v01.2.3_device", "v1.2.3_device_x", "v1.2_device"]
        for tags, live, flags, version, last_tag in [
            (["v0.1.0_device"], "0.1.0", {}, "0.1.1", "v0.1.0_device"),
            (["v0.1.0_device", "v0.1.99_device"], "0.1.99", {}, "0.2.1", "v0.1.99_device"),
            (["v0.1.5_device"], "0.1.5", {"minor": True}, "0.2.1", "v0.1.5_device"),
            (["v0.1.2_device"], "0.1.5", {}, "0.1.6", "v0.1.2_device"),
            (["v0.2.0_device"], "0.1.9", {}, "0.2.1", "v0.2.0_device"),
            (["v0.9.9_device"], "0.10.0", {}, "0.10.1", "v0.9.9_device"),
            (["v0.10.0_device", "v0.9.9_device"], "0.9.9", {}, "0.10.1", "v0.10.0_device"),
            (["v0.1.0_device", *ignored], "0.1.0", {}, "0.1.1", "v0.1.0_device"),
            (["v0.1.0_device"], "0.1.0", {"explicit": "0.3.0"}, "0.3.0", "v0.1.0_device"),
        ]:
            with self.subTest(tags=tags, live=live, flags=flags):
                self.assertEqual(rules.next_version(tags, live, **flags),
                                 {"version": version, "last_tag": last_tag, "live": live})

    def test_next_refuses(self):
        for explicit in ("0.1.0", "0.0.9", "0.01.0", "v0.1.0", "0.1"):
            with self.subTest(explicit=explicit), self.assertRaises(ValueError):
                rules.next_version(["v0.1.0_device"], "0.1.0", explicit=explicit)
        with self.assertRaisesRegex(ValueError, re.escape(ORIGIN_MANIFEST)):
            rules.next_version([], None, explicit="0.1.0")
        with self.assertRaisesRegex(ValueError, "first release"):
            rules.next_version(["v0.1.0_device"], None, explicit="0.1.1", allow_no_manifest=True)
        self.assertEqual(rules.next_version([], None, explicit="0.1.0", allow_no_manifest=True),
                         {"version": "0.1.0", "last_tag": "", "live": "0.0.0"})

    def test_a_manifest_that_is_not_one_cannot_be_read(self):
        tags, no_tags, manifest = self.root / "tags", self.root / "no-tags", self.root / "metadata.json"
        tags.write_text("v0.1.0_device\n")
        no_tags.write_text("")
        for text in ("not json", "[]", "{}", '{"version":"1.0"}'):
            with self.subTest(text=text):
                self.assertIsNone(rules.live_version(text))
                manifest.write_text(text)
                # Something is live, so not even the first release may go on without its version.
                for args in (("--tags", tags), ("--tags", no_tags, "--allow-no-manifest", "0.1.0")):
                    result = run("next", "--manifest", manifest, *args)
                    refused(self, result)
                    self.assertIn(f"the live manifest at {ORIGIN_MANIFEST} has no readable X.Y.Z version",
                                  result.stderr)

    def test_next_prints_one_value_a_line(self):
        tags, manifest = self.root / "tags", self.root / "metadata.json"
        tags.write_text("v0.1.0_device\nv0.1.0_desktop\n")
        manifest.write_text('{"version": "0.1.0", "notes": "Harness Device 0.1.0"}')
        result = run("next", "--tags", tags, "--manifest", manifest)
        self.assertEqual((result.returncode, result.stdout), (0, "version=0.1.1\nlast_tag=v0.1.0_device\nlive=0.1.0\n"),
                         result.stderr)
        tags.write_text("")
        result = run("next", "--tags", tags, "--allow-no-manifest", "0.1.0")
        self.assertEqual((result.returncode, result.stdout), (0, "version=0.1.0\nlast_tag=\nlive=0.0.0\n"), result.stderr)
        refused(self, run("next", "--manifest", manifest))  # a usage error is one ERROR line too


class RefTests(TempTest):
    def setUp(self):
        super().setUp()
        self.repo = self.root / "repo"
        self.repo.mkdir()
        git(self.repo, "init", "-q", "-b", "main")
        self.a = commit(self.repo, "A")
        self.b = commit(self.repo, "B")
        git(self.repo, "update-ref", "refs/remotes/origin/main", self.b)
        git(self.repo, "checkout", "-q", "-b", "side", self.a)
        self.c = commit(self.repo, "C")

    def test_ref_rules(self):
        for args in [("0.1.0", "refs/tags/v0.1.0_device", "true"), ("0.1.0", "refs/heads/main", "false")]:
            rules.check_ref(*args)
        bad_versions = ("0.1", "v0.1.0", "0.1.0_device", "01.2.3", "0.1.0\n", "$(id)")
        for args in [
            ("0.1.0", "refs/heads/main", "true"),
            ("0.1.0", "refs/tags/v0.1.1_device", "true"),
            ("0.1.0", "refs/tags/v0.1.0_desktop", "true"),
            ("0.1.0", "refs/heads/feat/x", "false"),
            ("0.1.0", "refs/tags/v0.1.0_device", "false"),
            *[(version, f"refs/tags/v{version}_device", "true") for version in bad_versions],
            *[(version, "refs/heads/main", "false") for version in bad_versions],
            *[("0.1.0", ref, publish) for publish in ("True", "1", "", "yes")
              for ref in ("refs/tags/v0.1.0_device", "refs/heads/main")],
        ]:
            with self.subTest(args=args), self.assertRaises(ValueError):
                rules.check_ref(*args)

    def test_the_runs_commit_must_be_on_main(self):
        rules.check_on_main(self.a, str(self.repo))
        rules.check_on_main(self.b, str(self.repo))
        with self.assertRaisesRegex(ValueError, "origin/main"):
            rules.check_on_main(self.c, str(self.repo))
        with self.assertRaises(ValueError):
            rules.check_on_main("a" * 40, str(self.repo))
        with mock.patch("subprocess.run", side_effect=AssertionError("Git ran")):
            for commit_ in ("--help", "-x", "HEAD", self.a[:12], self.a.upper()):
                with self.subTest(commit=commit_), self.assertRaises(ValueError):
                    rules.check_on_main(commit_, str(self.repo))
        other = self.root / "other"
        other.mkdir()
        git(other, "init", "-q", "-b", "main")
        with self.assertRaises(ValueError):
            rules.check_on_main(commit(other, "D"), str(other))

    def test_the_ref_command_checks_both(self):
        refused(self, run("ref", "0.1.0", "refs/tags/v0.1.0_device", "true", self.c, cwd=self.repo))
        result = run("ref", "0.1.0", "refs/tags/v0.1.0_device", "true", self.b, cwd=self.repo)
        self.assertEqual(result.returncode, 0, result.stderr)
        refused(self, run("ref", "0.1", "refs/tags/v0.1_device", "true", self.b, cwd=self.repo))


class ManifestTests(TempTest):
    def setUp(self):
        super().setUp()
        self.build = make_build(self.root / "build")

    def test_build_manifest_is_the_spec_shape(self):
        manifest = rules.build_manifest("0.1.0", self.build, "Harness Device 0.1.0\n\n- one\n\n", PUB_DATE, CDN)
        self.assertEqual(list(manifest), ["version", "notes", "pub_date", "platforms", "device-macos", "device-macos-dmg",
                                          "device-macos-arm64", "device-macos-arm64-dmg"])
        update = {"url": f"{CDN}/0.1.0/Harness-Device.app.tar.gz", "signature": SIGNATURE}
        self.assertEqual(manifest["platforms"], {"darwin-aarch64": update, "darwin-x86_64": update})
        archive = {"version": "0.1.0", "url": f"{CDN}/0.1.0/Harness-Device.app.tar.gz",
                   "sha256": hashlib.sha256(ARCHIVE).hexdigest(), "size": len(ARCHIVE)}
        dmg = {"version": "0.1.0", "url": f"{CDN}/0.1.0/Harness-Device.dmg",
               "sha256": hashlib.sha256(DMG).hexdigest(), "size": len(DMG)}
        # The app is universal: the arm64 pair names the same files as the other.
        for key, entry in {"device-macos": archive, "device-macos-arm64": archive,
                           "device-macos-dmg": dmg, "device-macos-arm64-dmg": dmg}.items():
            with self.subTest(key=key):
                self.assertEqual(manifest[key], entry)
                self.assertEqual(list(manifest[key]), ["version", "url", "sha256", "size"])
        self.assertEqual((manifest["version"], manifest["notes"], manifest["pub_date"]),
                         ("0.1.0", "Harness Device 0.1.0\n\n- one", PUB_DATE))

        notes, out = self.root / "notes.txt", self.root / "metadata.json"
        notes.write_text("Harness Device 0.1.0\n\n- one\n\n")
        result = run("build", "--version", "0.1.0", "--dir", self.build, "--notes-file", notes, "--pub-date", PUB_DATE,
                     "--base-url", CDN, "--out", out)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(out.read_text(), json.dumps(manifest, indent=2) + "\n")

        for name in FILES:
            with self.subTest(missing=name):
                folder = self.root / f"without-{name}"
                shutil.copytree(self.build, folder)
                (folder / name).unlink()
                with self.assertRaises(OSError):
                    rules.build_manifest("0.1.0", folder, "notes", PUB_DATE, CDN)
        for pub_date in ("2026-11-16 10:00:00", "2026-11-16T10:00:00+00:00", "2026-11-16T10:00Z", "2026-13-01T10:00:00Z",
                         "2026-1-16T10:00:00Z", "2026-11-16T10:00:00Z\n"):
            with self.subTest(pub_date=pub_date), self.assertRaises(ValueError):
                rules.build_manifest("0.1.0", self.build, "notes", pub_date, CDN)

    def test_sums_round_trip(self):
        sums = self.root / "sums.json"
        result = run("sums", "--dir", self.build, "--out", sums)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(sums.read_text()), {
            name: {"sha256": hashlib.sha256((self.build / name).read_bytes()).hexdigest(),
                   "size": (self.build / name).stat().st_size} for name in FILES})
        result = run("sums", "--dir", self.build, "--check", sums)
        self.assertEqual(result.returncode, 0, result.stderr)
        flip(self.build / "Harness-Device.dmg")
        result = run("sums", "--dir", self.build, "--check", sums)
        refused(self, result)
        self.assertIn("Harness-Device.dmg", result.stderr)

    def test_all_names_every_platform_at_one_version(self):
        build = make_build(self.root / "all", ALL)
        manifest = rules.build_manifest("0.1.0", build, "Harness Device 0.1.0", PUB_DATE, CDN, platforms="all")
        self.assertEqual(list(manifest), ["version", "notes", "pub_date", "platforms", "device-macos", "device-macos-dmg",
                                          "device-macos-arm64", "device-macos-arm64-dmg",
                                          *[installer for installer, _ in UPDATES.values()]])
        self.assertEqual(list(manifest["platforms"]), ["darwin-aarch64", "darwin-x86_64", *UPDATES])
        # Its macOS keys are a macOS release's.
        macos = rules.build_manifest("0.1.0", self.build, "Harness Device 0.1.0", PUB_DATE, CDN)
        self.assertEqual({key: manifest[key] for key in macos if key != "platforms"},
                         {key: value for key, value in macos.items() if key != "platforms"})
        self.assertEqual({key: manifest["platforms"][key] for key in macos["platforms"]}, macos["platforms"])
        for key, (installer, name) in UPDATES.items():
            with self.subTest(key=key):
                url = f"{CDN}/0.1.0/{name}"
                self.assertEqual(manifest["platforms"][key], {"url": url, "signature": f"{name}.sig bytes"})
                data = (build / name).read_bytes()
                # The installer is the update itself: its key and Tauri's name the same file.
                self.assertEqual(manifest[installer], {"version": "0.1.0", "url": url,
                                                       "sha256": hashlib.sha256(data).hexdigest(), "size": len(data)})
                self.assertEqual(list(manifest[installer]), ["version", "url", "sha256", "size"])

        notes, out = self.root / "notes.txt", self.root / "metadata.json"
        notes.write_text("Harness Device 0.1.0\n")
        result = run("build", "--version", "0.1.0", "--dir", build, "--notes-file", notes, "--pub-date", PUB_DATE,
                     "--base-url", CDN, "--out", out, "--platforms", "all")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(out.read_text(), json.dumps(manifest, indent=2) + "\n")

        for name in ALL_FILES[len(FILES):]:
            with self.subTest(missing=name):
                folder = self.root / f"without-{name}"
                shutil.copytree(build, folder)
                (folder / name).unlink()
                with self.assertRaises(OSError):
                    rules.build_manifest("0.1.0", folder, "notes", PUB_DATE, CDN, platforms="all")

    def test_sums_cover_one_part_each(self):
        everything = make_build(self.root / "all", ALL)
        default = self.root / "default.json"
        result = run("sums", "--dir", everything, "--out", default)
        self.assertEqual(result.returncode, 0, result.stderr)
        for part, names in PARTS.items():
            with self.subTest(part=part):
                sums = self.root / f"{part}.json"
                result = run("sums", "--part", part, "--dir", everything, "--out", sums)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(json.loads(sums.read_text()), {
                    name: {"sha256": hashlib.sha256((everything / name).read_bytes()).hexdigest(),
                           "size": (everything / name).stat().st_size} for name in names})
                # Its artifact alone misses no other part's file.
                alone = make_build(self.root / part, (part,))
                result = run("sums", "--part", part, "--dir", alone, "--check", sums)
                self.assertEqual(result.returncode, 0, result.stderr)
                flip(alone / names[-1])
                result = run("sums", "--part", part, "--dir", alone, "--check", sums)
                refused(self, result)
                self.assertIn(names[-1], result.stderr)
        # Without --part the part is macOS's, as the macOS job's calls have it.
        self.assertEqual(default.read_text(), (self.root / "macos.json").read_text())

    def test_each_part_brings_only_its_own_files(self):
        def linked(path):
            # The same bytes, so the sums alone would pass.
            path.rename(self.root / f"moved-{path.name}")
            path.symlink_to(self.root / f"moved-{path.name}")

        def folded(path):
            path.unlink()
            path.mkdir()

        for part, names in PARTS.items():
            # A file with another part's name: the part before it, macOS's with an AppImage's.
            other = PARTS[ALL[ALL.index(part) - 1]][0]
            for case, (entries, change) in {
                "another part's name": ([other], lambda folder: (folder / other).write_text("more")),
                "a hidden file": ([".hidden"], lambda folder: (folder / ".hidden").write_text("more")),
                "a link": (["link"], lambda folder: (folder / "link").symlink_to(names[0])),
                "a folder": (["more"], lambda folder: (folder / "more").mkdir()),
                "two entries": ([".hidden", "more"], lambda folder: [(folder / name).write_text("more")
                                                                     for name in ("more", ".hidden")]),
                "its own name, a link": ([names[0]], lambda folder: linked(folder / names[0])),
                "its own name, a folder": ([names[-1]], lambda folder: folded(folder / names[-1])),
                "its sums, a link": (["sums.json"], lambda folder: linked(folder / "sums.json")),
            }.items():
                with self.subTest(part=part, case=case):
                    folder = make_build(self.root / f"{part} {case}", (part,))
                    sums = folder / "sums.json"
                    result = run("sums", "--part", part, "--dir", folder, "--out", sums)
                    self.assertEqual(result.returncode, 0, result.stderr)
                    result = run("sums", "--part", part, "--dir", folder, "--check", sums)
                    self.assertEqual(result.returncode, 0, result.stderr)
                    change(folder)
                    result = run("sums", "--part", part, "--dir", folder, "--check", sums)
                    refused(self, result)
                    self.assertEqual(result.stderr, f"ERROR the {part} part in {folder} may hold only its own plain files, "
                                                    f"not {', '.join(entries)}\n")


class PublishTests(TempTest):
    def setUp(self):
        super().setUp()
        self.build = make_build(self.root / "build")
        bin_folder = self.root / "bin"
        bin_folder.mkdir()
        (bin_folder / "gcloud").write_text(GCLOUD)
        (bin_folder / "gcloud").chmod(0o755)
        os.environ["PATH"] = f"{bin_folder}{os.pathsep}{os.environ['PATH']}"
        self.new_cloud("cloud")

    def new_cloud(self, label):
        """An empty bucket, which the fake gcloud then uses."""
        self.cloud = self.root / label
        (self.cloud / "objects").mkdir(parents=True)
        (self.cloud / "generations.json").write_text("{}")
        os.environ["FAKE_GCLOUD"] = str(self.cloud)

    def put(self, name, data, generation=1):
        uri = f"{BUCKET}/{name}"
        path = self.cloud / "objects" / uri.removeprefix("gs://")
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data if isinstance(data, bytes) else data.encode())
        (self.cloud / "generations.json").write_text(json.dumps(dict(self.generations(), **{uri: generation})))

    def stored(self, name):
        return (self.cloud / "objects" / f"{BUCKET}/{name}".removeprefix("gs://")).read_bytes()

    def generations(self):
        return json.loads((self.cloud / "generations.json").read_text())

    def fail_call(self, when, stderr):
        (self.cloud / "fail.json").write_text(json.dumps({"when": when, "stderr": stderr}))

    def calls(self):
        log = self.cloud / "calls.jsonl"
        return [json.loads(line) for line in log.read_text().splitlines()] if log.exists() else []

    def steps(self):
        """Each gcloud call as (what, object): describe, cat, upload or download."""
        steps = []
        for call in self.calls():
            names = [arg for arg in call[2:] if not arg.startswith("--")]
            if call[1] == "cp":
                steps.append(("download", names[0]) if names[0].startswith("gs://") else ("upload", names[1]))
            else:
                steps.append(("cat" if call[1] == "cat" else "describe", names[-1]))
        return steps

    def uploads(self, version, files=FILES):
        """Each file uploaded, then read back."""
        return [step for name in files for step in (("upload", f"{BUCKET}/{version}/{name}"),
                                                   ("download", f"{BUCKET}/{version}/{name}"))]

    def publish(self, version, **platforms):
        return rules.publish(version, self.build, "Harness Device notes\n", PUB_DATE, **platforms)

    def test_first_release_writes_only_where_none_exists(self):
        written = self.publish("0.1.0")
        self.assertEqual(self.steps(), [("describe", LIVE), *self.uploads("0.1.0"), ("upload", LIVE)])
        self.assertIn("--if-generation-match=0", self.calls()[-1])
        self.assertEqual(json.loads(self.stored("metadata.json")), written)

    def test_publish_guards_the_generation_it_read(self):
        self.put("metadata.json", '{"version": "0.1.0"}', generation=7)
        written = self.publish("0.1.1")
        self.assertEqual(self.steps(), [("describe", LIVE), ("cat", f"{LIVE}#7"), *self.uploads("0.1.1"),
                                        ("upload", LIVE)])
        calls = self.calls()
        uploads = [call for call in calls if call[-1].startswith(f"{BUCKET}/0.1.1/")]
        self.assertEqual([call[:4] + call[5:] for call in uploads],
                         [["storage", "cp", "--no-clobber", "--cache-control=public, max-age=31536000, immutable",
                           f"{BUCKET}/0.1.1/{name}"] for name in FILES])
        self.assertEqual([Path(call[4]) for call in uploads], [self.build / name for name in FILES])
        self.assertEqual(calls[-1][3:], [LIVE, "--if-generation-match=7", "--content-type=application/json",
                                         "--cache-control=no-cache"])
        self.assertEqual(json.loads(self.stored("metadata.json")), written)
        self.assertEqual(self.generations()[LIVE], 8)
        self.assertEqual(written["device-macos-dmg"]["url"], f"{CDN}/0.1.1/Harness-Device.dmg")
        self.assertEqual(written["notes"], "Harness Device notes")

    def test_publish_refuses_a_version_not_greater(self):
        self.put("metadata.json", '{"version": "0.1.0"}', generation=7)
        with self.assertRaisesRegex(ValueError, "not greater"):
            self.publish("0.0.9")
        # Nor does an older release of every platform put back its installer, a rerun of its run included.
        self.build = make_build(self.root / "all", ALL)
        with self.assertRaisesRegex(ValueError, "not greater"):
            self.publish("0.0.9", platforms="all")
        self.assertNotIn("cp", [call[1] for call in self.calls()])

    def live_build(self, change=None):
        """This build live as 0.1.1 at generation 7, its three files in the bucket, as a run that wrote the manifest
        leaves it; notes and date of that run's own."""
        live = rules.build_manifest("0.1.1", self.build, "Harness Device 0.1.1", "2026-11-15T09:00:00Z", CDN)
        if change:
            change(live)
        self.put("metadata.json", json.dumps(live), generation=7)
        for name in FILES:
            self.put(f"0.1.1/{name}", (self.build / name).read_bytes())
        return live

    def test_a_rerun_of_the_live_build_writes_nothing(self):
        # So the run's verify step runs again, after a failed verify or a write gcloud timed out on.
        live = self.live_build()
        self.assertEqual(self.publish("0.1.1"), live)
        self.assertEqual(self.steps(), [("describe", LIVE), ("cat", f"{LIVE}#7")])
        self.assertEqual(self.generations()[LIVE], 7)

    def test_a_rerun_refuses_other_files_under_the_live_version(self):
        self.live_build(lambda live: live["platforms"]["darwin-aarch64"].update(signature="b3RoZXI="))
        with self.assertRaisesRegex(ValueError, "^0.1.1 is already published with other files; release a new version$"):
            self.publish("0.1.1")
        self.assertNotIn("cp", [call[1] for call in self.calls()])
        self.assertEqual(self.generations()[LIVE], 7)

    def test_a_refused_read_is_not_a_missing_manifest(self):
        self.fail_call(["describe"], "ERROR: (gcloud.storage.objects.describe) HTTPError 403: no storage.objects.get access")
        with self.assertRaisesRegex(RuntimeError, "403"):
            self.publish("0.1.0")
        self.assertNotIn("cp", [call[1] for call in self.calls()])

    def test_a_lost_race_never_overwrites(self):
        self.put("metadata.json", '{"version": "0.1.0"}', generation=7)
        self.fail_call(["--if-generation-match=7"], "ERROR: (gcloud.storage.cp) HTTPError 412: a pre-condition failed")
        notes = self.root / "notes.txt"
        notes.write_text("Harness Device 0.1.1\n")
        result = run("publish", "--version", "0.1.1", "--dir", self.build, "--notes-file", notes, "--pub-date", PUB_DATE)
        refused(self, result)
        self.assertIn("412", result.stderr)
        self.assertEqual(self.stored("metadata.json"), b'{"version": "0.1.0"}')
        self.assertEqual(self.generations()[LIVE], 7)

    def test_publish_stops_when_a_file_in_the_bucket_differs(self):
        for name in FILES:
            with self.subTest(name=name):
                self.new_cloud(f"cloud-{name}")
                self.put("metadata.json", '{"version": "0.1.0"}', generation=7)
                self.put(f"0.1.1/{name}", b"bytes of an earlier build")
                with self.assertRaisesRegex(ValueError, re.escape(name)):
                    self.publish("0.1.1")
                self.assertNotIn(("upload", LIVE), self.steps())
                self.assertEqual(self.stored("metadata.json"), b'{"version": "0.1.0"}')

    def test_a_second_run_with_the_same_files_finishes(self):
        self.put("metadata.json", '{"version": "0.1.0"}', generation=7)
        for name in FILES:
            self.put(f"0.1.1/{name}", (self.build / name).read_bytes())
        written = self.publish("0.1.1")
        self.assertEqual(json.loads(self.stored("metadata.json")), written)
        self.assertEqual(self.generations()[LIVE], 8)

    def test_macos_names_no_windows_or_linux_file(self):
        macos = self.build
        self.build = make_build(self.root / "all", ALL)
        written = self.publish("0.1.0", platforms="macos")
        self.assertEqual(self.steps(), [("describe", LIVE), *self.uploads("0.1.0"), ("upload", LIVE)])
        self.assertEqual(written, rules.build_manifest("0.1.0", macos, "Harness Device notes", PUB_DATE, CDN))

    def test_macos_refuses_while_windows_and_linux_are_live(self):
        # The manifest has one version: Windows' and Linux's apps would see 0.1.1, download 0.1.0's files, signed for
        # 0.1.0, and fail the signature check on every try until a release of every platform.
        live = rules.build_manifest("0.1.0", make_build(self.root / "all", ALL), "Harness Device 0.1.0",
                                    "2026-11-15T09:00:00Z", CDN, platforms="all")
        self.put("metadata.json", json.dumps(live, indent=2), generation=7)
        notes = self.root / "notes.txt"
        notes.write_text("Harness Device 0.1.1\n")
        result = run("publish", "--version", "0.1.1", "--dir", self.build, "--notes-file", notes,
                     "--pub-date", PUB_DATE)
        refused(self, result)
        self.assertEqual(result.stderr, "ERROR Windows and Linux are live: release with --platforms all\n")
        self.assertEqual(self.steps(), [("describe", LIVE), ("cat", f"{LIVE}#7")])
        self.assertEqual(self.generations()[LIVE], 7)

    def test_all_replaces_them(self):
        self.build = make_build(self.root / "all", ALL)
        live = rules.build_manifest("0.1.0", self.build, "Harness Device 0.1.0", "2026-11-15T09:00:00Z", CDN,
                                    platforms="all")
        self.put("metadata.json", json.dumps(live), generation=7)
        written = self.publish("0.1.1", platforms="all")
        # The one-line installer after the version checks, so an older run never rolls it back, and before the
        # manifest, so /device never shows the line while its script is missing.
        self.assertEqual(self.steps(), [("describe", LIVE), ("cat", f"{LIVE}#7"), *self.uploads("0.1.1", ALL_FILES),
                                        ("upload", INSTALLER_URI), ("upload", LIVE)])
        # Read fresh every time: the CDN keeps a positive max-age for a month (upload-desktop-install-sh.sh).
        self.assertIn(["storage", "cp", str(INSTALLER), INSTALLER_URI, "--content-type=text/x-shellscript; charset=utf-8",
                       "--cache-control=no-cache, no-store, must-revalidate"], self.calls())
        self.assertEqual(self.stored("install.sh"), INSTALLER.read_bytes())
        self.assertEqual(written, rules.build_manifest("0.1.1", self.build, "Harness Device notes", PUB_DATE, CDN,
                                                       platforms="all"))
        self.assertEqual(json.loads(self.stored("metadata.json")), written)

    def test_an_installer_that_does_not_parse_stops_the_release_before_any_upload(self):
        self.build = make_build(self.root / "all", ALL)
        broken = self.root / "device-install.sh"
        broken.write_text("if then\n")
        with mock.patch.object(rules, "INSTALLER", broken, create=True):
            with self.assertRaisesRegex(ValueError, "^device-install.sh does not parse as sh: "):
                self.publish("0.1.0", platforms="all")
        self.assertEqual(self.calls(), [])

    def test_a_rerun_compares_its_own_platforms(self):
        everything = make_build(self.root / "all", ALL)
        # macOS alone live at 0.1.1: a release of every platform finds no Windows or Linux files under it.
        self.live_build()
        self.build = everything
        with self.assertRaisesRegex(ValueError, "^0.1.1 is already published with other files; release a new version$"):
            self.publish("0.1.1", platforms="all")
        # Every platform live at 0.1.1: a rerun of every platform finds its own files; macOS alone may not go over it.
        live = rules.build_manifest("0.1.1", everything, "Harness Device 0.1.1", "2026-11-15T09:00:00Z", CDN,
                                    platforms="all")
        self.put("metadata.json", json.dumps(live), generation=8)
        self.assertEqual(self.publish("0.1.1", platforms="all"), live)
        with self.assertRaisesRegex(ValueError, "^Windows and Linux are live: release with --platforms all$"):
            self.publish("0.1.1", platforms="macos")
        self.assertNotIn("cp", [call[1] for call in self.calls()])
        self.assertEqual(self.generations()[LIVE], 8)

    def test_an_unknown_platforms_value_is_one_error_line(self):
        notes, out = self.root / "notes.txt", self.root / "out.json"
        notes.write_text("Harness Device 0.1.0\n")
        common = ("--version", "0.1.0", "--dir", self.build)
        release = (*common, "--notes-file", notes, "--pub-date", PUB_DATE)
        for args, option in [
            (("build", *release, "--base-url", CDN, "--out", out, "--platforms", "windows"), "--platforms"),
            (("publish", *release, "--platforms", "linux"), "--platforms"),
            (("verify", *common, "--platforms", "macos,all"), "--platforms"),
            (("sums", "--dir", self.build, "--out", out, "--part", "all"), "--part"),
        ]:
            with self.subTest(args=args):
                result = run(*args)
                refused(self, result)
                self.assertIn(f"argument {option}: invalid choice", result.stderr)
        self.assertEqual(self.calls(), [])
        self.assertFalse(out.exists())


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass  # the test's output stays its own


class TrickleHandler(BaseHTTPRequestHandler):
    """A 16-byte body, one byte every 0.5 s: never idle long enough for a socket timeout to fire."""

    def do_GET(self):
        self.send_response(200)
        self.send_header("Content-Length", "16")
        self.end_headers()
        try:
            for _ in range(16):
                self.wfile.write(b"x")
                time.sleep(0.5)
        except OSError:
            pass  # the client gave up, as it should

    def log_message(self, *args):
        pass


def serve(test, handler):
    """The base URL of handler served on 127.0.0.1 until test ends."""
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    test.addCleanup(thread.join, 10)
    test.addCleanup(server.server_close)
    test.addCleanup(server.shutdown)
    return f"http://127.0.0.1:{server.server_address[1]}"


class FetchTests(TempTest):
    def test_a_trickling_download_stops_at_its_deadline(self):
        base = serve(self, TrickleHandler)
        start = time.monotonic()
        with self.assertRaises(TimeoutError):
            rules.fetch(f"{base}/", 100, 2)
        self.assertLess(time.monotonic() - start, 4)

    def test_fetch_names_itself_to_the_server(self):
        agents = []

        class AgentHandler(BaseHTTPRequestHandler):
            def do_GET(self):
                agents.append(self.headers.get("User-Agent"))
                self.send_response(200)
                self.send_header("Content-Length", "0")
                self.end_headers()

            def log_message(self, *args):
                pass

        rules.fetch(f"{serve(self, AgentHandler)}/", 100, 5)
        self.assertEqual(agents, ["harness-device-release"])


class VerifyTests(TempTest):
    def setUp(self):
        super().setUp()
        self.build = make_build(self.root / "build")
        self.served = self.root / "served"
        self.base = serve(self, functools.partial(QuietHandler, directory=str(self.served)))

    def publish_copy(self, change=None, **platforms):
        """Serve the build as publish leaves it, with change applied to its manifest."""
        shutil.rmtree(self.served, ignore_errors=True)
        shutil.copytree(self.build, self.served / "0.1.0")
        manifest = rules.build_manifest("0.1.0", self.build, "Harness Device 0.1.0", PUB_DATE, self.base, **platforms)
        if change:
            change(manifest)
        (self.served / "metadata.json").write_text(json.dumps(manifest))

    def verify(self, **platforms):
        rules.verify("0.1.0", self.build, manifest_url=f"{self.base}/metadata.json", base_url=self.base, pause=0,
                     **platforms)

    def test_verify_passes_on_the_published_copy(self):
        self.publish_copy()
        self.verify()

    def test_verify_fails_on_each_difference(self):
        def outside():
            self.publish_copy(
                lambda manifest: manifest["device-macos-dmg"].update(url=f"{self.base}/0.0.9/Harness-Device.dmg"))
            (self.served / "0.0.9").mkdir()
            shutil.copyfile(self.build / "Harness-Device.dmg", self.served / "0.0.9" / "Harness-Device.dmg")

        for difference, change in {
            "a changed dmg byte": lambda: flip(self.served / "0.1.0" / "Harness-Device.dmg"),
            "a changed archive": lambda: flip(self.served / "0.1.0" / "Harness-Device.app.tar.gz"),
            "another signature": lambda: self.publish_copy(
                lambda manifest: manifest["platforms"]["darwin-x86_64"].update(signature="b3RoZXI=")),
            "another version": lambda: self.publish_copy(lambda manifest: manifest.update(version="0.1.1")),
            "another dmg sum": lambda: self.publish_copy(
                lambda manifest: manifest["device-macos-dmg"].update(sha256="0" * 64)),
            "no arm64 dmg": lambda: self.publish_copy(lambda manifest: manifest.pop("device-macos-arm64-dmg")),
            "a URL outside its version's folder": outside,
        }.items():
            with self.subTest(difference):
                self.publish_copy()
                change()
                with self.assertRaises(ValueError):
                    self.verify()

    def test_verify_downloads_each_file_it_names(self):
        requests = []

        class RecordingHandler(QuietHandler):
            def do_GET(self):
                requests.append(self.path)
                super().do_GET()

        self.base = serve(self, functools.partial(RecordingHandler, directory=str(self.served)))
        self.build = make_build(self.root / "all", ALL)
        macos = ["/metadata.json", "/0.1.0/Harness-Device.app.tar.gz", "/0.1.0/Harness-Device.dmg"]
        self.publish_copy()
        self.verify(platforms="macos")
        self.assertEqual(requests, macos)

        requests.clear()
        self.publish_copy(platforms="all")
        self.verify(platforms="all")
        self.assertEqual(requests, [*macos, *[f"/0.1.0/{name}" for *_, name in UPDATES.values()]])
        for *_, name in UPDATES.values():
            with self.subTest(changed=name):
                self.publish_copy(platforms="all")
                flip(self.served / "0.1.0" / name)
                with self.assertRaisesRegex(ValueError, re.escape(name)):
                    self.verify(platforms="all")


if __name__ == "__main__":
    unittest.main()

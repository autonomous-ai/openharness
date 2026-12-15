"""The CLI release's and the Windows staging publish's uploads against a fake store (#5406): the real scripts, copied
into a temporary tree with the files they call, over a fake gcloud. A rerun after a partial upload goes on when the same
bytes are there, fails when other bytes are, and a manifest that cannot be read stops the run."""
import gzip
import hashlib
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]

# A bucket under STORE/bucket, by object path; each object keeps its generation beside it in <name>.gen.
GCLOUD = r'''
import json, os, shutil, sys
from pathlib import Path
root = Path(os.environ["STORE"])
args = sys.argv[1:]
fail = os.environ.get("STORE_FAIL", "")
with (root / "gcloud.log").open("a") as log:
    log.write(" ".join(args) + "\n")
def stored(uri):
    assert uri.startswith("gs://fixture-bucket/"), uri
    return root / "bucket" / uri.split("#")[0][len("gs://fixture-bucket/"):]
def generation(path):
    mark = path.with_name(path.name + ".gen")
    return int(mark.read_text()) if mark.exists() else 0
def missing(command, uri):
    print(f"ERROR: (gcloud.storage.{command}) {uri} not found: 404.", file=sys.stderr)
    sys.exit(1)
flags = {arg.split("=", 1)[0]: arg.split("=", 1)[-1] for arg in args if arg.startswith("--")}
plain = [arg for arg in args if not arg.startswith("--")]
if plain == ["storage"]:
    sys.exit(0)
if plain[:2] == ["storage", "ls"]:
    if fail == "manifest-read" and plain[2].endswith("metadata.json"):
        print("ERROR: (gcloud.storage.ls) HTTPError 403: caller does not have storage.objects.list access.",
              file=sys.stderr)
        sys.exit(1)
    if fail == "manifest-read-404-words" and plain[2].endswith("metadata.json"):
        print("ERROR: (gcloud.auth) The credentials file /run/404/key.json was not found.", file=sys.stderr)
        sys.exit(1)
    if not stored(plain[2]).exists():
        print(f"ERROR: (gcloud.storage.ls) One or more URLs matched no objects: {plain[2]}", file=sys.stderr)
        sys.exit(1)
    print(plain[2])
elif plain[:3] == ["storage", "objects", "describe"]:
    path = stored(plain[3])
    if not path.exists():
        missing("objects.describe", plain[3])
    if flags.get("--format") == "value(generation)":
        print(generation(path))
    else:
        print(json.dumps({"generation": str(generation(path)), "size": path.stat().st_size}))
elif plain[:2] == ["storage", "cat"]:
    path = stored(plain[2])
    assert plain[2].endswith(f"#{generation(path)}"), plain
    sys.stdout.buffer.write(path.read_bytes())
elif plain[:2] == ["storage", "cp"]:
    source, target = plain[2:4]
    if source.startswith("gs://"):
        if not stored(source).exists():
            missing("cp", source)
        shutil.copyfile(stored(source), target)
        sys.exit(0)
    path = stored(target)
    if "--if-generation-match" in flags and int(flags["--if-generation-match"]) != generation(path):
        print("HTTPError 412: At least one of the pre-conditions you specified did not hold.", file=sys.stderr)
        sys.exit(1)
    path.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(source, path)
    path.with_name(path.name + ".gen").write_text(str(generation(path) + 1))
else:
    raise AssertionError("unexpected gcloud call: " + repr(args))
'''

# A gpgv that passes only for the fake keyring's bytes, the detached signature and then the signed list (#5422).
GPGV = r'''
import sys
from pathlib import Path
args = sys.argv[1:]
if len(args) != 4 or args[0] != "--keyring" or Path(args[1]).read_bytes() != b"keyring" \
        or not args[2].endswith("/SHASUMS256.txt.sig") or not args[3].endswith("/SHASUMS256.txt"):
    sys.exit(f"unexpected gpgv call: {args!r}")
sys.exit(1 if b"BAD" in Path(args[2]).read_bytes() else 0)
'''


class FakeStore:
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.tree, self.store, self.bin = self.root / "tree", self.root / "store", self.root / "bin"
        for folder in (self.store, self.bin):
            folder.mkdir()
        self.tool("gcloud", GCLOUD)
        self.env = dict(os.environ, PATH=f"{self.bin}{os.pathsep}{os.environ['PATH']}", STORE=str(self.store),
                        GCS_BUCKET="fixture-bucket")

    def tool(self, name, source):
        path = self.bin / name
        path.write_text(f"#!{sys.executable} -I\n{source}")
        path.chmod(0o755)

    def copy(self, *paths):
        for path in paths:
            (self.tree / path).parent.mkdir(parents=True, exist_ok=True)
            shutil.copy(ROOT / path, self.tree / path)

    def stored(self, path):
        return self.store / "bucket" / path

    def generation(self, path):
        mark = self.stored(path).with_name(self.stored(path).name + ".gen")
        return int(mark.read_text()) if mark.exists() else 0


class CliUploadTests(FakeStore, unittest.TestCase):
    """cli/scripts/upload-cli.sh --no-build over a fake dist/: its checks are the bundle's own, stood in for here."""

    def setUp(self):
        super().setUp()
        self.copy("cli/scripts/upload-cli.sh", "cli/scripts/merge-manifest.mjs", "cli/scripts/lib/gcs.sh",
                  "cli/scripts/lib/runtimeManifest.mjs", "scripts/gcs_put_once.py")
        for check in ("test-core-harness-upgrade.mjs", "check-lean-bundle.mjs", "check-inbox-bundle.mjs"):
            (self.tree / "cli/scripts" / check).write_text("")
        (self.tree / "cli/package.json").write_text('{"version": "1.2.2"}')
        self.tool("curl", "import sys\nsys.exit(22)\n")
        self.build("")

    def build(self, mark):
        dist = self.tree / "cli/dist"
        dist.mkdir(parents=True, exist_ok=True)
        (dist / "cli.js").write_text(f"#!/usr/bin/env node\nconsole.log('1.2.3')\n// {mark}\n")
        (dist / "notify.mjs").write_text("// notify\n")
        (dist / "inbox.mjs").write_text("// inbox\n")

    def upload(self, **env):
        return subprocess.run(["bash", str(self.tree / "cli/scripts/upload-cli.sh"), "--no-build", "1.2.3"],
                              env=dict(self.env, **env), capture_output=True, text=True, timeout=60)

    FILES = ("harness/cli/1.2.3/cli.js", "harness/cli/1.2.3/notify.mjs", "harness/cli/1.2.3/inbox.mjs")
    MANIFEST = "harness/cli/metadata.json"

    def test_nothing_there_uploads_each_file_and_writes_the_manifest_beside_the_other_keys(self):
        self.stored(self.MANIFEST).parent.mkdir(parents=True)
        self.stored(self.MANIFEST).write_text('{"desktop-macos": {"version": "1.4.80"}}')
        result = self.upload()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        for path in self.FILES:
            self.assertIn(f">> uploaded gs://fixture-bucket/{path} (", result.stdout)
            self.assertEqual(self.generation(path), 1)
        manifest = json.loads(self.stored(self.MANIFEST).read_text())
        self.assertEqual(manifest["cli"]["version"], "1.2.3")
        self.assertEqual(manifest["desktop-macos"], {"version": "1.4.80"})

    def test_a_rerun_with_the_same_bytes_skips_each_file_and_still_writes_the_manifest(self):
        self.assertEqual(self.upload().returncode, 0)
        result = self.upload()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        for path in self.FILES:
            self.assertIn(f">> already uploaded: gs://fixture-bucket/{path} (sha256=", result.stdout)
            self.assertEqual(self.generation(path), 1)
        self.assertEqual(self.generation(self.MANIFEST), 2)

    def test_a_rerun_with_other_bytes_fails_naming_the_path_and_writes_nothing(self):
        self.assertEqual(self.upload().returncode, 0)
        before = self.stored(self.FILES[0]).read_text()
        self.build("rebuilt")
        result = self.upload()
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn(f"error: gs://fixture-bucket/{self.FILES[0]} already holds different bytes", result.stderr)
        self.assertEqual(self.stored(self.FILES[0]).read_text(), before)
        self.assertEqual(self.generation(self.MANIFEST), 1)

    def test_a_manifest_read_that_fails_otherwise_stops_before_any_upload(self):
        # Words that hold "404" and "not found" are no absence either: only gcloud's own not-found is (#5406).
        for failure in ("manifest-read", "manifest-read-404-words"):
            with self.subTest(failure=failure):
                result = self.upload(STORE_FAIL=failure)
                self.assertNotEqual(result.returncode, 0, result.stdout)
                self.assertIn(f"could not check gs://fixture-bucket/{self.MANIFEST}", result.stderr)
                self.assertNotIn("creating", result.stdout)
                self.assertFalse(any(self.stored(path).exists() for path in (*self.FILES, self.MANIFEST)))

    # The create-only refusal also kept an older version from being published again; the merge keeps that (#5406).
    def test_an_older_version_than_the_published_one_is_refused(self):
        self.stored(self.MANIFEST).parent.mkdir(parents=True)
        self.stored(self.MANIFEST).write_text('{"cli": {"version": "1.2.10"}}')
        result = self.upload()
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn("1.2.3 is older than the published 1.2.10", result.stderr)
        self.assertEqual(self.stored(self.MANIFEST).read_text(), '{"cli": {"version": "1.2.10"}}')
        # Refused before any upload: an older version's immutable paths are never taken.
        self.assertFalse(any(self.stored(path).exists() for path in self.FILES))

    def test_a_manifest_that_does_not_parse_stops_and_stays(self):
        self.stored(self.MANIFEST).parent.mkdir(parents=True)
        self.stored(self.MANIFEST).write_text('{"desktop-macos": ')
        result = self.upload()
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn("does not hold a JSON object", result.stderr)
        self.assertEqual(self.stored(self.MANIFEST).read_text(), '{"desktop-macos": ')


class WindowsStagingTests(FakeStore, unittest.TestCase):
    """desktop/scripts/publish-desktop-windows-staging.sh; the zips' shape is check-windows-zip.py's to check, stood in
    for here."""

    def setUp(self):
        super().setUp()
        self.copy("desktop/scripts/publish-desktop-windows-staging.sh", "cli/scripts/lib/gcs.sh",
                  "cli/scripts/lib/runtimeManifest.mjs", "scripts/gcs_put_once.py")
        (self.tree / "desktop/scripts/check-windows-zip.py").write_text("")
        self.files = self.root / "files"
        self.files.mkdir()
        self.build("")

    def build(self, mark):
        for arch in ("x64", "arm64"):
            (self.files / f"harness-desktop-1.2.3-windows-{arch}.zip").write_text(f"{arch} zip{mark}")
        (self.files / "harness-install.exe").write_text(f"MZ installer{mark}")

    def publish(self):
        return subprocess.run(["bash", str(self.tree / "desktop/scripts/publish-desktop-windows-staging.sh"), "1.2.3",
                               *(str(self.files / name) for name in ("harness-desktop-1.2.3-windows-x64.zip",
                                                                       "harness-desktop-1.2.3-windows-arm64.zip",
                                                                       "harness-install.exe"))],
                              env=self.env, capture_output=True, text=True, timeout=60)

    FILES = tuple(f"harness/staging/desktop/1.2.3/{name}" for name in (
        "harness-desktop-1.2.3-windows-x64.zip", "harness-desktop-1.2.3-windows-arm64.zip", "harness-install.exe"))
    MANIFEST = "harness/staging/desktop/metadata.json"

    def test_nothing_there_uploads_each_file_and_writes_the_manifest(self):
        result = self.publish()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        for path in self.FILES:
            self.assertIn(f">> uploaded gs://fixture-bucket/{path} (", result.stdout)
        self.assertEqual(set(json.loads(self.stored(self.MANIFEST).read_text())),
                         {"desktop-windows-x64", "desktop-windows-arm64", "desktop-windows-installer"})

    def test_a_rerun_with_the_same_bytes_skips_each_file_and_still_writes_the_manifest(self):
        self.assertEqual(self.publish().returncode, 0)
        result = self.publish()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        for path in self.FILES:
            self.assertIn(f">> already uploaded: gs://fixture-bucket/{path} (sha256=", result.stdout)
            self.assertEqual(self.generation(path), 1)
        self.assertEqual(self.generation(self.MANIFEST), 2)

    def test_a_rerun_with_other_bytes_fails_naming_the_path_and_writes_nothing(self):
        self.assertEqual(self.publish().returncode, 0)
        self.build(" rebuilt")
        result = self.publish()
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn(f"error: gs://fixture-bucket/{self.FILES[0]} already holds different bytes", result.stderr)
        self.assertEqual(self.stored(self.FILES[0]).read_text(), "x64 zip")
        self.assertEqual(self.generation(self.MANIFEST), 1)


class CliStagingTests(FakeStore, unittest.TestCase):
    """cli/scripts/publish-cli-staging.sh --no-build over a fake dist/: the bundle checks are stood in for here."""

    def setUp(self):
        super().setUp()
        self.copy("cli/scripts/publish-cli-staging.sh", "cli/scripts/lib/gcs.sh", "cli/scripts/lib/runtimeManifest.mjs",
                  "scripts/gcs_put_once.py")
        for check in ("test-core-harness-upgrade.mjs", "check-lean-bundle.mjs", "check-inbox-bundle.mjs"):
            (self.tree / "cli/scripts" / check).write_text("")
        self.build("")

    def build(self, mark):
        dist = self.tree / "cli/dist"
        dist.mkdir(parents=True, exist_ok=True)
        (dist / "cli.js").write_text(f"#!/usr/bin/env node\nconsole.log('1.2.3-dev.1')\n// {mark}\n")
        (dist / "notify.mjs").write_text("// notify\n")
        (dist / "inbox.mjs").write_text("// inbox\n")

    def publish(self):
        return subprocess.run(["bash", str(self.tree / "cli/scripts/publish-cli-staging.sh"), "1.2.3-dev.1", "--no-build"],
                              env=self.env, capture_output=True, text=True, timeout=60)

    FILES = tuple(f"harness/staging/cli/1.2.3-dev.1/{name}" for name in ("cli.js", "notify.mjs", "inbox.mjs"))
    MANIFEST = "harness/staging/cli/metadata.json"

    def test_nothing_there_uploads_each_file_and_writes_the_manifest(self):
        result = self.publish()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        for path in self.FILES:
            self.assertIn(f">> uploaded gs://fixture-bucket/{path} (", result.stdout)
        self.assertEqual(json.loads(self.stored(self.MANIFEST).read_text())["cli"]["version"], "1.2.3-dev.1")

    def test_a_rerun_with_the_same_bytes_skips_each_file_and_still_writes_the_manifest(self):
        self.assertEqual(self.publish().returncode, 0)
        result = self.publish()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        for path in self.FILES:
            self.assertIn(f">> already uploaded: gs://fixture-bucket/{path} (sha256=", result.stdout)
            self.assertEqual(self.generation(path), 1)
        self.assertEqual(self.generation(self.MANIFEST), 2)

    def test_a_rerun_with_other_bytes_fails_naming_the_path_and_writes_nothing(self):
        self.assertEqual(self.publish().returncode, 0)
        before = self.stored(self.FILES[0]).read_text()
        self.build("rebuilt")
        result = self.publish()
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn(f"error: gs://fixture-bucket/{self.FILES[0]} already holds different bytes", result.stderr)
        self.assertEqual(self.stored(self.FILES[0]).read_text(), before)
        self.assertEqual(self.generation(self.MANIFEST), 1)


class PtyPayloadTests(FakeStore, unittest.TestCase):
    """cli/scripts/publish-pty-payload.sh: it zips each payload folder itself, so the same files give the same bytes."""

    FILES = ("harness-pty.exe", "harness-launch.exe", "harness.exe", "conpty.dll", "OpenConsole.exe",
             "harness-serial.exe")

    def setUp(self):
        super().setUp()
        self.copy("cli/scripts/publish-pty-payload.sh", "cli/scripts/lib/gcs.sh", "cli/scripts/lib/runtimeManifest.mjs",
                  "scripts/gcs_put_once.py")
        self.payloads = {arch: self.root / arch for arch in ("x64", "arm64")}
        self.build("")

    def build(self, mark):
        for arch, folder in self.payloads.items():
            folder.mkdir(exist_ok=True)
            for name in self.FILES:
                (folder / name).write_text(f"{arch} {name}{mark}")
                os.utime(folder / name, (1_700_000_000, 1_700_000_000))

    def publish(self):
        return subprocess.run(["bash", str(self.tree / "cli/scripts/publish-pty-payload.sh"), "1.2.3",
                               str(self.payloads["x64"]), str(self.payloads["arm64"])],
                              env=self.env, capture_output=True, text=True, timeout=60)

    ZIPS = tuple(f"harness/pty/1.2.3/harness-pty-1.2.3-{key}.zip" for key in ("win32-x64", "win32-arm64"))
    MANIFEST = "harness/staging/pty/metadata.json"

    def test_nothing_there_uploads_each_zip_and_writes_the_manifest(self):
        result = self.publish()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        for path in self.ZIPS:
            self.assertIn(f">> uploaded gs://fixture-bucket/{path} (", result.stdout)
        self.assertEqual(set(json.loads(self.stored(self.MANIFEST).read_text())["pty"]), {"win32-x64", "win32-arm64"})

    def test_a_rerun_with_the_same_files_skips_each_zip_and_still_writes_the_manifest(self):
        self.assertEqual(self.publish().returncode, 0)
        # A rerun downloads the payload again: the same files with other times and modes give the same zips.
        for folder in self.payloads.values():
            for name in self.FILES:
                os.utime(folder / name, (1_800_000_000, 1_800_000_000))
                (folder / name).chmod(0o755)
        result = self.publish()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        for path in self.ZIPS:
            self.assertIn(f">> already uploaded: gs://fixture-bucket/{path} (sha256=", result.stdout)
            self.assertEqual(self.generation(path), 1)
        self.assertEqual(self.generation(self.MANIFEST), 2)

    def test_an_older_version_than_the_published_one_is_refused_before_any_upload(self):
        self.stored(self.MANIFEST).parent.mkdir(parents=True)
        published = '{"pty": {"win32-x64": {"version": "1.2.4"}}}'
        self.stored(self.MANIFEST).write_text(published)
        result = self.publish()
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn("1.2.3 is older than the published 1.2.4", result.stderr)
        self.assertFalse(any(self.stored(path).exists() for path in self.ZIPS))
        self.assertEqual(self.stored(self.MANIFEST).read_text(), published)

    def test_a_rerun_with_other_files_fails_naming_the_path_and_writes_nothing(self):
        self.assertEqual(self.publish().returncode, 0)
        before = self.stored(self.ZIPS[0]).read_bytes()
        self.build(" rebuilt")
        result = self.publish()
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn(f"error: gs://fixture-bucket/{self.ZIPS[0]} already holds different bytes", result.stderr)
        self.assertEqual(self.stored(self.ZIPS[0]).read_bytes(), before)
        self.assertEqual(self.generation(self.MANIFEST), 1)


class ManagedRuntimeCases:
    """The cases every managed runtime publisher shares: the subclass names its files, manifest and publish()."""

    def test_nothing_there_uploads_each_archive_and_writes_the_manifest_beside_the_other_keys(self):
        self.stored(self.MANIFEST).parent.mkdir(parents=True)
        self.stored(self.MANIFEST).write_text('{"other": {"kept": true}}')
        result = self.publish()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        for path in self.FILES:
            self.assertIn(f">> uploaded gs://fixture-bucket/{path} (", result.stdout)
        manifest = json.loads(self.stored(self.MANIFEST).read_text())
        self.assertEqual(manifest["other"], {"kept": True})
        self.assertEqual(len(manifest[self.KEY]), len(self.FILES))

    def test_a_rerun_with_the_same_bytes_skips_each_archive_and_still_writes_the_manifest(self):
        self.assertEqual(self.publish().returncode, 0)
        result = self.publish()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        for path in self.FILES:
            self.assertIn(f">> already uploaded: gs://fixture-bucket/{path} (sha256=", result.stdout)
            self.assertEqual(self.generation(path), 1)
        self.assertEqual(self.generation(self.MANIFEST), 2)

    def test_a_rerun_with_other_bytes_fails_naming_the_path_and_overwrites_nothing(self):
        self.assertEqual(self.publish().returncode, 0)
        before = self.stored(self.FILES[0]).read_bytes()
        self.build(b" rebuilt")
        result = self.publish()
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn(f"error: gs://fixture-bucket/{self.FILES[0]} already holds different bytes", result.stderr)
        self.assertEqual(self.stored(self.FILES[0]).read_bytes(), before)
        self.assertEqual(self.generation(self.MANIFEST), 1)

    def test_a_manifest_read_that_fails_otherwise_stops_before_any_upload(self):
        result = self.publish(STORE_FAIL="manifest-read")
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn(f"could not check gs://fixture-bucket/{self.MANIFEST}", result.stderr)
        self.assertFalse(any(self.stored(path).exists() for path in (*self.FILES, self.MANIFEST)))

    def test_a_manifest_that_does_not_parse_stops_and_stays(self):
        self.stored(self.MANIFEST).parent.mkdir(parents=True)
        self.stored(self.MANIFEST).write_text('{"other": ')
        result = self.publish()
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn("metadata.json is not a JSON object", result.stderr)
        self.assertEqual(self.stored(self.MANIFEST).read_text(), '{"other": ')


class ManagedNodeRuntimeTests(ManagedRuntimeCases, FakeStore, unittest.TestCase):
    """desktop/scripts/publish-managed-node-runtime.sh against a fake nodejs.org (file://)."""

    KEY = "node"
    MANIFEST = "harness/staging/runtime/metadata.json"
    ARCHIVES = tuple(f"node-v24.0.1-{name}.tar.gz" for name in ("darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64"))
    FILES = tuple(f"harness/runtime/node/v24.0.1/{name}" for name in ARCHIVES)

    def setUp(self):
        super().setUp()
        self.copy("desktop/scripts/publish-managed-node-runtime.sh", "cli/scripts/lib/gcs.sh",
                  "cli/scripts/lib/verify-node-shasums.sh", "scripts/gcs_put_once.py")
        self.dist = self.root / "dist" / "v24.0.1"
        self.dist.mkdir(parents=True)
        self.build(b"")
        # The signed list (#5422): a fake keyring, its pin, and a gpgv that checks what it is handed and fails a
        # signature that says BAD, as gpgv does for a list someone changed.
        (self.root / "pubring.kbx").write_bytes(b"keyring")
        (self.dist / "SHASUMS256.txt.sig").write_bytes(b"signature")
        self.tool("gpgv", GPGV)
        self.env.update(NODE_RELEASE_KEYRING_URL=(self.root / "pubring.kbx").as_uri(),
                        NODE_RELEASE_KEYRING_SHA256=hashlib.sha256(b"keyring").hexdigest())

    def build(self, mark):
        sums = []
        for name in self.ARCHIVES:
            data = name.encode() + mark
            (self.dist / name).write_bytes(data)
            sums.append(f"{hashlib.sha256(data).hexdigest()}  {name}")
        (self.dist / "SHASUMS256.txt").write_text("\n".join(sums) + "\n")

    def publish(self, **env):
        return subprocess.run(["bash", str(self.tree / "desktop/scripts/publish-managed-node-runtime.sh"), "24.0.1"],
                              env=dict(self.env, NODE_DIST_BASE=(self.root / "dist").as_uri(), **env),
                              capture_output=True, text=True, timeout=60)

    def test_a_list_whose_signature_does_not_verify_uploads_nothing(self):
        (self.dist / "SHASUMS256.txt.sig").write_bytes(b"BAD signature")
        result = self.publish()
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("error: SHASUMS256.txt does not carry a valid signature from a Node release key", result.stderr)
        self.assertFalse(any(self.stored(path).exists() for path in (*self.FILES, self.MANIFEST)))
        self.assertNotIn(" cp ", (self.store / "gcloud.log").read_text())

    def test_a_keyring_that_is_not_the_pinned_one_uploads_nothing(self):
        result = self.publish(NODE_RELEASE_KEYRING_SHA256="b" * 64)
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("does not match its pinned sha256", result.stderr)
        self.assertFalse(any(self.stored(path).exists() for path in (*self.FILES, self.MANIFEST)))


class ManagedTmuxRuntimeTests(ManagedRuntimeCases, FakeStore, unittest.TestCase):
    """desktop/scripts/publish-managed-tmux-runtime.sh over archives build-managed-tmux.sh would make."""

    KEY = "tmux"
    MANIFEST = "harness/runtime/tmux/metadata.json"
    ARCHIVES = tuple(f"tmux-3.5a-{platform}.tar.gz" for platform in ("darwin-arm64", "darwin-x64"))
    FILES = tuple(f"harness/runtime/tmux/v3.5a/{name}" for name in ARCHIVES)

    def setUp(self):
        super().setUp()
        self.copy("desktop/scripts/publish-managed-tmux-runtime.sh", "cli/scripts/lib/gcs.sh", "scripts/gcs_put_once.py")
        self.archives = self.root / "archives"
        self.archives.mkdir()
        self.build(b"")

    def build(self, mark):
        for name in self.ARCHIVES:
            root = name[:-len(".tar.gz")]
            # Fixed times: the same files give the same bytes, as a rebuild of the same tmux does.
            with gzip.GzipFile(self.archives / name, "wb", mtime=0) as packed, tarfile.open(fileobj=packed, mode="w") as archive:
                data = b"tmux" + mark
                info = tarfile.TarInfo(f"{root}/bin/tmux")
                info.size, info.mtime = len(data), 0
                archive.addfile(info, io.BytesIO(data))

    def publish(self, **env):
        return subprocess.run(["bash", str(self.tree / "desktop/scripts/publish-managed-tmux-runtime.sh"), "3.5a",
                               str(self.archives)], env=dict(self.env, **env), capture_output=True, text=True, timeout=60)


if __name__ == "__main__":
    unittest.main()

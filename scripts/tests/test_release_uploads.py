"""The CLI release's and the Windows staging publish's uploads against a fake store (#5406): the real scripts, copied
into a temporary tree with the files they call, over a fake gcloud. A rerun after a partial upload goes on when the same
bytes are there, fails when other bytes are, and a manifest that cannot be read stops the run."""
import gzip
import hashlib
import io
import json
import os
import re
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
    # A stored object has a generation of 1 or more, like a real one; one seeded without a mark is at 1.
    mark = path.with_name(path.name + ".gen")
    return int(mark.read_text()) if mark.exists() else int(path.exists())
def missing(command, uri):
    print(f"ERROR: (gcloud.storage.{command}) {uri} not found: 404.", file=sys.stderr)
    sys.exit(1)
flags = {arg.split("=", 1)[0]: arg.split("=", 1)[-1] for arg in args if arg.startswith("--")}
plain = [arg for arg in args if not arg.startswith("--")]
if plain == ["storage"]:
    sys.exit(0)
if plain[:2] == ["storage", "ls"]:
    if not stored(plain[2]).exists():
        print(f"ERROR: (gcloud.storage.ls) One or more URLs matched no objects: {plain[2]}", file=sys.stderr)
        sys.exit(1)
    print(plain[2])
elif plain[:3] == ["storage", "objects", "describe"]:
    # The one read of a manifest before a publish reads its generation first (gcs_manifest.py, #5434).
    if fail in ("manifest-describe", "manifest-read") and plain[3].endswith("metadata.json"):
        print("ERROR: (gcloud.storage.objects.describe) HTTPError 403: caller does not have storage.objects.get access.",
              file=sys.stderr)
        sys.exit(1)
    if fail == "manifest-read-404-words" and plain[3].endswith("metadata.json"):
        print("ERROR: (gcloud.auth) The credentials file /run/404/key.json was not found.", file=sys.stderr)
        sys.exit(1)
    path = stored(plain[3])
    if not path.exists():
        missing("objects.describe", plain[3])
    if flags.get("--format") == "value(generation)":
        print(generation(path))
        # Another publisher writes the manifest right after its generation was read, before the pinned read (#5421).
        if plain[3].endswith("metadata.json") and os.environ.get("STORE_RACE_READ") and not (root / "read-raced").exists():
            (root / "read-raced").touch()
            other = json.loads(path.read_text())
            other[os.environ["STORE_RACE_KEY"]] = json.loads(os.environ["STORE_RACE_VALUE"])
            written = generation(path) + 1
            path.write_text(json.dumps(other))
            path.with_name(path.name + ".gen").write_text(str(written))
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
        # A pinned read of a generation that is no longer there matches nothing, as gcloud's does.
        if "#" in source and int(source.rsplit("#", 1)[1]) != generation(stored(source)):
            print(f"ERROR: (gcloud.storage.cp) The following URLs matched no objects or files: {source}", file=sys.stderr)
            sys.exit(1)
        shutil.copyfile(stored(source), target)
        sys.exit(0)
    path = stored(target)
    # Another publisher writes the manifest between this one's read and its write, STORE_RACE times (#5421): it sets
    # STORE_RACE_KEY to STORE_RACE_VALUE in what is stored, a generation later.
    race = root / "race-left"
    if target.endswith("metadata.json") and "--if-generation-match" in flags and os.environ.get("STORE_RACE"):
        left = int(race.read_text()) if race.exists() else int(os.environ["STORE_RACE"])
        if left > 0:
            other = json.loads(path.read_text()) if path.exists() else {}
            other[os.environ["STORE_RACE_KEY"]] = json.loads(os.environ["STORE_RACE_VALUE"])
            written = generation(path) + 1
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(json.dumps(other))
            path.with_name(path.name + ".gen").write_text(str(written))
            race.write_text(str(left - 1))
    if "--if-generation-match" in flags and int(flags["--if-generation-match"]) != generation(path):
        print("HTTPError 412: At least one of the pre-conditions you specified did not hold.", file=sys.stderr)
        sys.exit(1)
    written = generation(path) + 1
    path.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(source, path)
    path.with_name(path.name + ".gen").write_text(str(written))
    # gcloud's own retry after a write that landed: the write is there, and the retry is told 412 (#5434), once.
    if target.endswith("metadata.json") and os.environ.get("STORE_LAND_THEN_412") and not (root / "landed").exists():
        (root / "landed").touch()
        print("HTTPError 412: At least one of the pre-conditions you specified did not hold.", file=sys.stderr)
        sys.exit(1)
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
        return int(mark.read_text()) if mark.exists() else int(self.stored(path).exists())


class ConcurrentWriterCase:
    """Another publisher writing the manifest between this one's read and its write keeps its entry (#5421): the write
    is generation-checked, read again, merged again and retried. The subclass names KEY, its own entry."""

    def run_publish(self, **env):
        return (self.upload if hasattr(self, "upload") else self.publish)(**env)

    def test_another_publisher_writing_meanwhile_keeps_its_entry(self):
        result = self.run_publish(STORE_RACE="1", STORE_RACE_KEY="other-publisher", STORE_RACE_VALUE='{"version": "9.9.9"}')
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("changed since it was read", result.stdout)
        manifest = json.loads(self.stored(self.MANIFEST).read_text())
        self.assertEqual(manifest["other-publisher"], {"version": "9.9.9"})
        self.assertIn(self.KEY, manifest)

    # The one read of the manifest before any upload is gcs_manifest.py --check (#5434): a manifest that is there but
    # does not read as a JSON object stops the publish before a single file goes up, and stays as it was.
    def test_a_manifest_that_does_not_parse_stops_before_any_upload(self):
        self.stored(self.MANIFEST).parent.mkdir(parents=True, exist_ok=True)
        self.stored(self.MANIFEST).write_text('{"other": ')
        result = self.run_publish()
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn(f"gs://fixture-bucket/{self.MANIFEST}#1 is not a JSON object", result.stderr)
        self.assertEqual([path for path in getattr(self, "ZIPS", self.FILES) if self.stored(path).exists()], [])
        self.assertEqual(self.stored(self.MANIFEST).read_text(), '{"other": ')


class CliUploadTests(ConcurrentWriterCase, FakeStore, unittest.TestCase):
    KEY = "cli"

    """cli/scripts/upload-cli.sh over a fake dist/, as bundle-cli.sh leaves it."""

    def setUp(self):
        super().setUp()
        self.copy("cli/scripts/upload-cli.sh", "cli/scripts/cli-entry.mjs", "cli/scripts/lib/gcs.sh",
                  "cli/scripts/lib/runtimeManifest.mjs", "scripts/gcs_put_once.py", "scripts/gcs_manifest.py")
        self.build("")

    def build(self, mark):
        dist = self.tree / "cli/dist"
        dist.mkdir(parents=True, exist_ok=True)
        # It ends any run that starts it: an upload never does.
        (dist / "cli.js").write_text(f"#!/usr/bin/env node\nprocess.exit(9)\n// {mark}\n")
        (dist / "notify.mjs").write_text("// notify\n")
        (dist / "inbox.mjs").write_text("// inbox\n")

    def upload(self, **env):
        return self.command("1.2.3", **env)

    def command(self, *args, **env):
        return subprocess.run(["bash", str(self.tree / "cli/scripts/upload-cli.sh"), *args],
                              env=dict(self.env, **{"METADATA_PATH": self.MANIFEST, **env}), capture_output=True,
                              text=True, timeout=60)

    FILES = ("harness/cli/1.2.3/cli.js", "harness/cli/1.2.3/notify.mjs", "harness/cli/1.2.3/inbox.mjs")
    MANIFEST = "harness/cli/metadata.json"

    def test_it_takes_one_plain_version_and_nothing_else(self):
        for args in ((), ("1.2",), ("1.2.3-dev.1",), ("--no-build", "1.2.3"), ("1.2.3", "1.2.4")):
            with self.subTest(args=args):
                result = self.command(*args)
                self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
                self.assertIn("usage: ", result.stderr)
                self.assertFalse((self.store / "bucket").exists())

    # Left out by mistake, a dry run would write the manifest every daemon reads.
    def test_it_takes_no_manifest_for_granted(self):
        result = self.upload(METADATA_PATH="")
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn("METADATA_PATH", result.stderr)
        self.assertFalse((self.store / "bucket").exists())

    def test_a_file_the_bundle_lacks_stops_before_any_upload(self):
        for name in ("cli.js", "notify.mjs", "inbox.mjs"):
            with self.subTest(name=name):
                self.build("")
                (self.tree / "cli/dist" / name).unlink()
                result = self.upload()
                self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
                self.assertIn(f"error: cli/dist/{name} is missing", result.stderr)
                self.assertFalse((self.store / "bucket").exists())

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

    def test_a_rerun_with_the_same_bytes_skips_each_file_and_its_manifest_change(self):
        self.assertEqual(self.upload().returncode, 0)
        result = self.upload()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        for path in self.FILES:
            self.assertIn(f">> already uploaded: gs://fixture-bucket/{path} (sha256=", result.stdout)
            self.assertEqual(self.generation(path), 1)
        # Its manifest change is already there: done once, with no second write (#5421).
        self.assertIn("already holds", result.stdout)
        self.assertEqual(self.generation(self.MANIFEST), 1)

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
                self.assertIn(f"cannot read gs://fixture-bucket/{self.MANIFEST}'s generation", result.stderr)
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
        self.assertIn(f"gs://fixture-bucket/{self.MANIFEST}#1 is not a JSON object", result.stderr)
        self.assertEqual(self.stored(self.MANIFEST).read_text(), '{"desktop-macos": ')


class CliBundleTests(FakeStore, unittest.TestCase):
    """cli/scripts/bundle-cli.sh over a fake npm; its checks of the bundle are stood in for here."""

    CHECKS = ("test-core-harness-upgrade.mjs", "check-lean-bundle.mjs", "check-inbox-bundle.mjs")

    def setUp(self):
        super().setUp()
        self.copy("cli/scripts/bundle-cli.sh")
        for check in self.CHECKS:
            self.check_says(check, 0)
        self.tool("npm", "import os, sys\nfrom pathlib import Path\n"
                         "print('required:', os.environ.get('HARNESS_REQUIRE_PROCESS_IMAGES'), sys.argv[1:])\n"
                         "dist = Path('dist'); dist.mkdir(exist_ok=True)\n"
                         "said = os.environ.get('SAYS', os.environ['ADAPTER_VERSION'])\n"
                         "first = os.environ.get('FIRST', '#!/usr/bin/env node')\n"
                         "(dist / 'cli.js').write_text(f'{first}\\nconsole.log(\"{said}\")\\n')\n"
                         "(dist / 'notify.mjs').write_text('// notify')\n"
                         "if 'NO_INBOX' not in os.environ: (dist / 'inbox.mjs').write_text('// inbox')\n")

    def check_says(self, check, status):
        (self.tree / "cli/scripts" / check).write_text(f"console.log('ran {check}'); process.exit({status})\n")

    def bundle(self, *args, **env):
        shutil.rmtree(self.tree / "cli/dist", ignore_errors=True)
        return subprocess.run(["bash", str(self.tree / "cli/scripts/bundle-cli.sh"), *(args or ("1.2.3",))],
                              env=dict(self.env, **env), capture_output=True, text=True, timeout=60)

    # On a Mac a bundle with no artifact named makes its own native helpers (build-bundle.mjs); a release never does (#6319).
    def test_it_bundles_with_the_releases_own_native_helpers_and_runs_every_check(self):
        for given in ({}, {"HARNESS_REQUIRE_PROCESS_IMAGES": "0"}):
            with self.subTest(given=given):
                result = self.bundle(**given)
                self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
                self.assertIn("required: 1 ['run', 'bundle']\n", result.stdout)
                for check in self.CHECKS:
                    self.assertIn(f"ran {check}\n", result.stdout)

    def test_a_bundle_that_fails_a_check_fails_it(self):
        for why, given, says in (("another version", {"SAYS": "1.2.2"}, "reports '1.2.2', not 1.2.3"),
                                 ("no shebang", {"FIRST": "// none"}, "lost its shebang"),
                                 ("a file missing", {"NO_INBOX": "1"}, "inbox.mjs is missing")):
            with self.subTest(why=why):
                result = self.bundle(**given)
                self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
                self.assertIn(says, result.stderr)
        for check in self.CHECKS:
            with self.subTest(check=check):
                self.check_says(check, 1)
                self.assertNotEqual(self.bundle().returncode, 0)
                self.check_says(check, 0)

    def test_it_takes_one_plain_version(self):
        for args in (("1.2",), ("--no-build",), ("1.2.3", "1.2.4")):
            with self.subTest(args=args):
                result = self.bundle(*args)
                self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
                self.assertFalse((self.tree / "cli/dist").exists())


class WindowsStagingTests(ConcurrentWriterCase, FakeStore, unittest.TestCase):
    # Staging's Windows keys are Tim's (desktop/RELEASE.md, "Tim: the bridge release").
    KEY = "tim-windows-x64"

    """desktop/scripts/publish-desktop-windows-staging.sh; the zips' shape is check-windows-zip.py's to check, stood in
    for here."""

    def setUp(self):
        super().setUp()
        self.copy("desktop/scripts/publish-desktop-windows-staging.sh", "cli/scripts/lib/gcs.sh",
                  "cli/scripts/lib/runtimeManifest.mjs", "scripts/gcs_put_once.py", "scripts/gcs_manifest.py")
        (self.tree / "desktop/scripts/check-windows-zip.py").write_text("")
        self.files = self.root / "files"
        self.files.mkdir()
        self.build("")

    def build(self, mark):
        for arch in ("x64", "arm64"):
            (self.files / f"harness-desktop-1.2.3-windows-{arch}.zip").write_text(f"{arch} zip{mark}")
        (self.files / "harness-install.exe").write_text(f"MZ installer{mark}")

    def publish(self, **env):
        return subprocess.run(["bash", str(self.tree / "desktop/scripts/publish-desktop-windows-staging.sh"), "1.2.3",
                               *(str(self.files / name) for name in ("harness-desktop-1.2.3-windows-x64.zip",
                                                                       "harness-desktop-1.2.3-windows-arm64.zip",
                                                                       "harness-install.exe"))],
                              env=dict(self.env, **env), capture_output=True, text=True, timeout=60)

    FILES = tuple(f"harness/staging/desktop/1.2.3/{name}" for name in (
        "harness-desktop-1.2.3-windows-x64.zip", "harness-desktop-1.2.3-windows-arm64.zip", "harness-install.exe"))
    MANIFEST = "harness/staging/desktop/metadata.json"

    def test_nothing_there_uploads_each_file_and_writes_the_manifest(self):
        result = self.publish()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        for path in self.FILES:
            self.assertIn(f">> uploaded gs://fixture-bucket/{path} (", result.stdout)
        self.assertEqual(set(json.loads(self.stored(self.MANIFEST).read_text())),
                         {"tim-windows-x64", "tim-windows-arm64", "tim-windows-installer"})

    def test_a_rerun_with_the_same_bytes_skips_each_file_and_its_manifest_change(self):
        self.assertEqual(self.publish().returncode, 0)
        result = self.publish()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        for path in self.FILES:
            self.assertIn(f">> already uploaded: gs://fixture-bucket/{path} (sha256=", result.stdout)
            self.assertEqual(self.generation(path), 1)
        # Its manifest change is already there: done once, with no second write (#5421).
        self.assertIn("already holds", result.stdout)
        self.assertEqual(self.generation(self.MANIFEST), 1)

    def test_a_rerun_with_other_bytes_fails_naming_the_path_and_writes_nothing(self):
        self.assertEqual(self.publish().returncode, 0)
        self.build(" rebuilt")
        result = self.publish()
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn(f"error: gs://fixture-bucket/{self.FILES[0]} already holds different bytes", result.stderr)
        self.assertEqual(self.stored(self.FILES[0]).read_text(), "x64 zip")
        self.assertEqual(self.generation(self.MANIFEST), 1)


class CliStagingTests(ConcurrentWriterCase, FakeStore, unittest.TestCase):
    KEY = "cli"

    """cli/scripts/publish-cli-staging.sh --no-build over a fake dist/: the bundle checks are stood in for here."""

    def setUp(self):
        super().setUp()
        self.copy("cli/scripts/publish-cli-staging.sh", "cli/scripts/cli-entry.mjs", "cli/scripts/lib/gcs.sh",
                  "scripts/gcs_put_once.py", "scripts/gcs_manifest.py")
        for check in ("test-core-harness-upgrade.mjs", "check-lean-bundle.mjs", "check-inbox-bundle.mjs"):
            (self.tree / "cli/scripts" / check).write_text("")
        self.build("")

    def build(self, mark):
        dist = self.tree / "cli/dist"
        dist.mkdir(parents=True, exist_ok=True)
        (dist / "cli.js").write_text(f"#!/usr/bin/env node\nconsole.log('1.2.3-dev.1')\n// {mark}\n")
        (dist / "notify.mjs").write_text("// notify\n")
        (dist / "inbox.mjs").write_text("// inbox\n")

    def publish(self, **env):
        return subprocess.run(["bash", str(self.tree / "cli/scripts/publish-cli-staging.sh"), "1.2.3-dev.1", "--no-build"],
                              env=dict(self.env, **env), capture_output=True, text=True, timeout=60)

    FILES = tuple(f"harness/staging/cli/1.2.3-dev.1/{name}" for name in ("cli.js", "notify.mjs", "inbox.mjs"))
    MANIFEST = "harness/staging/cli/metadata.json"

    def test_nothing_there_uploads_each_file_and_writes_the_manifest(self):
        result = self.publish()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        for path in self.FILES:
            self.assertIn(f">> uploaded gs://fixture-bucket/{path} (", result.stdout)
        self.assertEqual(json.loads(self.stored(self.MANIFEST).read_text())["cli"]["version"], "1.2.3-dev.1")

    def test_a_rerun_with_the_same_bytes_skips_each_file_and_its_manifest_change(self):
        self.assertEqual(self.publish().returncode, 0)
        result = self.publish()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        for path in self.FILES:
            self.assertIn(f">> already uploaded: gs://fixture-bucket/{path} (sha256=", result.stdout)
            self.assertEqual(self.generation(path), 1)
        # Its manifest change is already there: done once, with no second write (#5421).
        self.assertIn("already holds", result.stdout)
        self.assertEqual(self.generation(self.MANIFEST), 1)

    def test_a_rerun_with_other_bytes_fails_naming_the_path_and_writes_nothing(self):
        self.assertEqual(self.publish().returncode, 0)
        before = self.stored(self.FILES[0]).read_text()
        self.build("rebuilt")
        result = self.publish()
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn(f"error: gs://fixture-bucket/{self.FILES[0]} already holds different bytes", result.stderr)
        self.assertEqual(self.stored(self.FILES[0]).read_text(), before)
        self.assertEqual(self.generation(self.MANIFEST), 1)


class PtyPayloadTests(ConcurrentWriterCase, FakeStore, unittest.TestCase):
    KEY = "pty"

    """cli/scripts/publish-pty-payload.sh: it zips each payload folder itself, so the same files give the same bytes."""

    FILES = ("harness-pty.exe", "harness-launch.exe", "harness.exe", "conpty.dll", "OpenConsole.exe",
             "harness-serial.exe")

    def setUp(self):
        super().setUp()
        self.copy("cli/scripts/publish-pty-payload.sh", "cli/scripts/lib/gcs.sh", "cli/scripts/lib/runtimeManifest.mjs",
                  "scripts/gcs_put_once.py", "scripts/gcs_manifest.py")
        self.payloads = {arch: self.root / arch for arch in ("x64", "arm64")}
        self.build("")

    def build(self, mark):
        for arch, folder in self.payloads.items():
            folder.mkdir(exist_ok=True)
            for name in self.FILES:
                (folder / name).write_text(f"{arch} {name}{mark}")
                os.utime(folder / name, (1_700_000_000, 1_700_000_000))

    def publish(self, **env):
        return subprocess.run(["bash", str(self.tree / "cli/scripts/publish-pty-payload.sh"), "1.2.3",
                               str(self.payloads["x64"]), str(self.payloads["arm64"])],
                              env=dict(self.env, **env), capture_output=True, text=True, timeout=60)

    ZIPS = tuple(f"harness/pty/1.2.3/harness-pty-1.2.3-{key}.zip" for key in ("win32-x64", "win32-arm64"))
    MANIFEST = "harness/staging/pty/metadata.json"

    def test_nothing_there_uploads_each_zip_and_writes_the_manifest(self):
        result = self.publish()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        for path in self.ZIPS:
            self.assertIn(f">> uploaded gs://fixture-bucket/{path} (", result.stdout)
        self.assertEqual(set(json.loads(self.stored(self.MANIFEST).read_text())["pty"]), {"win32-x64", "win32-arm64"})

    def test_a_rerun_with_the_same_files_skips_each_zip_and_its_manifest_change(self):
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
        # Its manifest change is already there: done once, with no second write (#5421).
        self.assertIn("already holds", result.stdout)
        self.assertEqual(self.generation(self.MANIFEST), 1)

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


class ManagedRuntimeCases(ConcurrentWriterCase):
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

    def test_a_rerun_with_the_same_bytes_skips_each_archive_and_its_manifest_change(self):
        self.assertEqual(self.publish().returncode, 0)
        result = self.publish()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        for path in self.FILES:
            self.assertIn(f">> already uploaded: gs://fixture-bucket/{path} (sha256=", result.stdout)
            self.assertEqual(self.generation(path), 1)
        # Its manifest change is already there: done once, with no second write (#5421).
        self.assertIn("already holds", result.stdout)
        self.assertEqual(self.generation(self.MANIFEST), 1)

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
        self.assertIn(f"cannot read gs://fixture-bucket/{self.MANIFEST}'s generation", result.stderr)
        self.assertFalse(any(self.stored(path).exists() for path in (*self.FILES, self.MANIFEST)))

    def test_a_manifest_that_does_not_parse_stops_and_stays(self):
        self.stored(self.MANIFEST).parent.mkdir(parents=True)
        self.stored(self.MANIFEST).write_text('{"other": ')
        result = self.publish()
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn(f"gs://fixture-bucket/{self.MANIFEST}#1 is not a JSON object", result.stderr)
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
                  "cli/scripts/lib/verify-node-shasums.sh", "scripts/gcs_put_once.py", "scripts/gcs_manifest.py")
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
        self.copy("desktop/scripts/publish-managed-tmux-runtime.sh", "cli/scripts/lib/gcs.sh", "scripts/gcs_put_once.py",
                  "scripts/gcs_manifest.py")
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


class WorkflowManifestWriteTests(unittest.TestCase):
    """The release workflows write a manifest only through scripts/gcs_manifest.py (#5421): a plain copy into the bucket
    drops what another publish wrote in between, and runtimeManifest.mjs keeps only its entry command."""

    WORKFLOWS = sorted((ROOT / ".github/workflows").glob("*.yml"))

    def runs(self):
        for workflow in self.WORKFLOWS:
            # A shell line continued with a backslash is one command.
            yield workflow.name, re.sub(r"\\\n\s*", " ", workflow.read_text(encoding="utf-8"))

    def test_no_workflow_copies_a_manifest_into_the_bucket(self):
        for name, text in self.runs():
            with self.subTest(workflow=name):
                writes = [line.strip() for line in text.splitlines()
                          if re.search(r"gcloud storage cp\b", line) and re.search(r"gs://\S*metadata\.json\"?\s*$", line)]
                self.assertEqual(writes, [])

    def test_runtime_manifest_is_called_only_for_its_commands(self):
        for name, text in self.runs():
            with self.subTest(workflow=name):
                commands = re.findall(r"runtimeManifest\.mjs\"?\s+(\S+)", text)
                self.assertLessEqual(set(commands), {"entry"})


class ManifestWriteTests(FakeStore, unittest.TestCase):
    """scripts/gcs_manifest.py, the one generation-checked manifest write (#5421): a change is merged into what was read
    at one generation and written only if that generation is still there; another writer in between makes it read,
    merge and try again, at most three times."""

    MANIFEST = "harness/staging/runtime/metadata.json"
    URI = f"gs://fixture-bucket/{MANIFEST}"

    def setUp(self):
        super().setUp()
        self.copy("scripts/gcs_manifest.py", "scripts/gcs_put_once.py")
        self.values = self.root / "values"
        self.values.mkdir()

    def value(self, name, document):
        path = self.values / name
        path.write_text(json.dumps(document))
        return str(path)

    def write(self, *change, check=False, **env):
        return subprocess.run([sys.executable, "-I", str(self.tree / "scripts/gcs_manifest.py"),
                               *(["--check"] if check else []), self.URI, *change],
                              env=dict(self.env, **env), capture_output=True, text=True, timeout=60)

    def stored_json(self):
        return json.loads(self.stored(self.MANIFEST).read_text())

    def seed(self, document):
        self.stored(self.MANIFEST).parent.mkdir(parents=True, exist_ok=True)
        self.stored(self.MANIFEST).write_text(json.dumps(document))
        self.stored(self.MANIFEST).with_name("metadata.json.gen").write_text("1")

    PTY = {"win32-x64": {"version": "1.2.3", "url": "https://cdn.example/x64.zip", "sha256": "a" * 64, "size": 1}}

    def test_a_first_write_creates_the_manifest_at_generation_zero(self):
        result = self.write("fields", "pty", self.value("pty.json", self.PTY))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.stored_json(), {"pty": self.PTY})
        self.assertIn("--if-generation-match=0", (self.store / "gcloud.log").read_text())

    def test_a_change_keeps_every_entry_it_does_not_name(self):
        self.seed({"cli": {"version": "0.7.50"}, "pty": {"win32-arm64": {"version": "1.2.2"}}})
        result = self.write("fields", "pty", self.value("pty.json", self.PTY),
                            "keys", self.value("mac.json", {"desktop-macos": {"version": "1.4.80"}}))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.stored_json(), {"cli": {"version": "0.7.50"},
                                              "pty": {"win32-arm64": {"version": "1.2.2"}, **self.PTY},
                                              "desktop-macos": {"version": "1.4.80"}})
        self.assertIn("--if-generation-match=1", (self.store / "gcloud.log").read_text())

    def test_another_writer_in_between_is_read_again_and_kept(self):
        self.seed({"cli": {"version": "0.7.50"}})
        result = self.write("fields", "pty", self.value("pty.json", self.PTY),
                            STORE_RACE="1", STORE_RACE_KEY="node", STORE_RACE_VALUE='{"linux-x64": {"version": "v24"}}')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn(f"{self.URI} changed since it was read (generation 1): reading it again, try 2 of 3", result.stdout)
        self.assertEqual(self.stored_json(), {"cli": {"version": "0.7.50"}, "node": {"linux-x64": {"version": "v24"}},
                                              "pty": self.PTY})

    def test_three_writers_in_a_row_stop_it_and_it_writes_nothing(self):
        self.seed({"cli": {"version": "0.7.50"}})
        result = self.write("fields", "pty", self.value("pty.json", self.PTY),
                            STORE_RACE="3", STORE_RACE_KEY="node", STORE_RACE_VALUE='{"linux-x64": {"version": "v24"}}')
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn(f"{self.URI} changed while it was written 3 times (generations 1, 2, 3)", result.stderr)
        self.assertNotIn("pty", self.stored_json())

    def test_a_newer_release_landing_in_between_refuses_the_older_one(self):
        self.seed({"cli": {"version": "0.7.50"}})
        result = self.write("keys", self.value("cli.json", {"cli": {"version": "0.7.51"}}), "--not-older", "0.7.51", "cli",
                            STORE_RACE="1", STORE_RACE_KEY="cli", STORE_RACE_VALUE='{"version": "0.7.52"}')
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn("0.7.51 is older than the published 0.7.52 (cli)", result.stderr)
        self.assertEqual(self.stored_json(), {"cli": {"version": "0.7.52"}})

    # The Desktop manifest's rule (desktop/RELEASE.md, "Tim: the bridge release"), held on the manifest as read at the
    # write, a race's re-read too: the desktop-* keys stay frozen at the bridge, and tim-* keys go only where the bridge
    # put the first ones.
    TIM = {"tim-macos": {"version": "1.5.1"}, "tim-macos-dmg": {"version": "1.5.1"}}

    def test_desktop_shape_refuses_tims_keys_on_a_manifest_the_bridge_has_not_reached(self):
        self.seed({"desktop-macos": {"version": "1.5.0"}})
        for check in (True, False):
            with self.subTest(check=check):
                result = self.write("keys", self.value("tim.json", self.TIM), "--desktop-shape", check=check)
                self.assertNotEqual(result.returncode, 0, result.stdout)
                self.assertIn("the bridge release has not reached it", result.stderr)
                self.assertEqual(self.stored_json(), {"desktop-macos": {"version": "1.5.0"}})

    # Nothing writes a desktop-* key again: not onto a live manifest, not onto a fresh document, not as a rerun.
    def test_desktop_shape_refuses_every_old_key_anywhere(self):
        old = {"desktop-macos": {"version": "1.5.1"}, "desktop-macos-dmg": {"version": "1.5.1"}}
        # The last seed already holds these very entries: a rerun is refused too, never "already written".
        for seed in ({}, {"desktop-macos": {"version": "1.5.0"}, "desktop-macos-dmg": {"version": "1.5.0"}},
                     {"desktop-macos": {"version": "1.5.0"}, "tim-macos": {"version": "1.5.0"}},
                     {"cli": {"version": "0.7.50"}, "tim-linux-x64": {}}, dict(old, **{"tim-macos": {"version": "1.5.1"}})):
            for check in (True, False):
                with self.subTest(seed=seed, check=check):
                    self.seed(seed)
                    result = self.write("keys", self.value("old.json", old), "--desktop-shape", check=check)
                    self.assertNotEqual(result.returncode, 0, result.stdout)
                    self.assertIn("the desktop-* keys stay frozen at the bridge release", result.stderr)
                    self.assertEqual(self.stored_json(), seed)
        self.seed({"tim-macos": {"version": "1.5.0"}})
        result = self.write("keys", self.value("mixed.json", dict(self.TIM, **{"desktop-linux-x64": {"version": "1.5.1"}})),
                            "--desktop-shape")
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertEqual(self.stored_json(), {"tim-macos": {"version": "1.5.0"}})

    # The live Desktop manifest refuses the old keys with or without --desktop-shape: no flag turns the rule off.
    def test_the_live_desktop_manifest_refuses_every_old_key_without_the_flag(self):
        self.MANIFEST = "harness/desktop/metadata.json"
        self.URI = f"gs://fixture-bucket/{self.MANIFEST}"
        live = {"desktop-macos": {"version": "1.4.77"}, "tim-macos": {"version": "1.4.78"}}
        old = {"desktop-macos": {"version": "1.4.79"}}
        for change, again in ((("keys", self.value("old.json", old)), False),
                              (("fields", "desktop-macos", self.value("fields.json", {"version": "1.4.79"})), False),
                              (("keys", self.value("same.json", {"desktop-macos": live["desktop-macos"]})), True)):
            for check in (True, False):
                with self.subTest(change=change[0], again=again, check=check):
                    self.seed(live)
                    result = self.write(*change, check=check)
                    self.assertNotEqual(result.returncode, 0, result.stdout)
                    self.assertIn("the desktop-* keys stay frozen at the bridge release", result.stderr)
                    self.assertEqual(self.stored_json(), live)
        # Tim's keys still go there without the flag.
        self.seed(live)
        result = self.write("keys", self.value("tim.json", self.TIM))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.stored_json(), dict(live, **self.TIM))

    def test_desktop_shape_holds_on_a_race_re_read(self):
        result = self.write("keys", self.value("tim.json", self.TIM), "--desktop-shape",
                            STORE_RACE="1", STORE_RACE_KEY="desktop-macos", STORE_RACE_VALUE='{"version": "1.5.0"}')
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn("reading it again, try 2 of 3", result.stdout)
        self.assertIn("the bridge release has not reached it", result.stderr)
        self.assertEqual(self.stored_json(), {"desktop-macos": {"version": "1.5.0"}})

    def test_desktop_shape_lets_tims_keys_onto_an_empty_or_bridged_manifest(self):
        for seed in ({}, {"desktop-macos": {"version": "1.5.0"}, "tim-macos": {"version": "1.5.0"}}):
            with self.subTest(seed=seed):
                self.seed(seed)
                result = self.write("keys", self.value("tim.json", self.TIM), "--desktop-shape")
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(self.stored_json(), {**seed, **self.TIM})

    def test_an_entry_that_is_not_an_object_is_never_merged_into(self):
        self.seed({"pty": "corrupt"})
        result = self.write("fields", "pty", self.value("pty.json", self.PTY))
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn("the manifest's pty entry is str 'corrupt', not an object", result.stderr)
        self.assertEqual(self.stored_json(), {"pty": "corrupt"})

    def test_a_read_that_fails_otherwise_or_a_manifest_that_does_not_parse_writes_nothing(self):
        self.seed({"cli": {"version": "0.7.50"}})
        result = self.write("fields", "pty", self.value("pty.json", self.PTY), STORE_FAIL="manifest-describe")
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn("HTTPError 403", result.stderr)
        self.assertEqual(self.stored_json(), {"cli": {"version": "0.7.50"}})
        self.stored(self.MANIFEST).write_text('{"cli": ')
        result = self.write("fields", "pty", self.value("pty.json", self.PTY))
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn("is not a JSON object", result.stderr)
        self.assertEqual(self.stored(self.MANIFEST).read_text(), '{"cli": ')

    # The firmware's rule (#5421): a release counted its version from what its key held, so the write goes on only while
    # the key still holds that version; another board's write in between is read again and kept.
    PRO = {"version": "0.1.38", "url": "https://cdn.example/0.1.38.bin", "sha256": "b" * 64, "size": 5}

    def test_held_writes_over_another_boards_write_and_keeps_the_withdrawn_list(self):
        self.seed({"harness-pro": {"version": "0.1.37", "url": "u", "sha256": "a" * 64, "size": 4, "withdrawn": ["0.1.36"]}})
        result = self.write("fields", "harness-pro", self.value("pro.json", self.PRO), "--held", "harness-pro", "0.1.37",
                            STORE_RACE="1", STORE_RACE_KEY="commander", STORE_RACE_VALUE='{"version": "0.1.17"}')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.stored_json(), {"harness-pro": {**self.PRO, "withdrawn": ["0.1.36"]},
                                              "commander": {"version": "0.1.17"}})

    def test_held_refuses_when_its_own_key_moved_in_between(self):
        self.seed({"harness-pro": {"version": "0.1.37"}})
        result = self.write("fields", "harness-pro", self.value("pro.json", self.PRO), "--held", "harness-pro", "0.1.37",
                            STORE_RACE="1", STORE_RACE_KEY="harness-pro", STORE_RACE_VALUE='{"version": "0.1.36"}')
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn("harness-pro holds 0.1.36, not 0.1.37: someone published meanwhile", result.stderr)
        self.assertEqual(self.stored_json(), {"harness-pro": {"version": "0.1.36"}})

    def test_held_empty_means_the_key_is_not_there_yet(self):
        result = self.write("fields", "harness-max", self.value("max.json", self.PRO), "--held", "harness-max", "")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.stored_json(), {"harness-max": self.PRO})
        result = self.write("fields", "harness-max", self.value("max.json", {**self.PRO, "version": "0.1.39"}),
                            "--held", "harness-max", "")
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn("harness-max holds 0.1.38, not none", result.stderr)

    # --check reads, merges and checks as a write would, and writes nothing: a release stops before its image upload
    # when the manifest it would write cannot be read or merged.
    def test_check_reads_merges_and_checks_and_writes_nothing(self):
        self.seed({"harness-pro": {"version": "0.1.37"}})
        result = self.write("fields", "harness-pro", self.value("pro.json", self.PRO),
                            "--held", "harness-pro", "0.1.37", check=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.stored_json(), {"harness-pro": {"version": "0.1.37"}})
        self.assertNotIn("--if-generation-match", (self.store / "gcloud.log").read_text())
        result = self.write("fields", "harness-pro", self.value("pro.json", self.PRO),
                            "--held", "harness-pro", "0.1.36", check=True)
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn("harness-pro holds 0.1.37, not 0.1.36", result.stderr)

    # A writer landing between the generation read and the pinned read is a lost race too: read again, not a stop.
    def test_a_writer_between_the_generation_and_the_pinned_read_is_read_again(self):
        self.seed({"cli": {"version": "0.7.50"}})
        result = self.write("fields", "pty", self.value("pty.json", self.PTY),
                            STORE_RACE_READ="1", STORE_RACE_KEY="node", STORE_RACE_VALUE='{"linux-x64": {"version": "v24"}}')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn(f"{self.URI} changed since it was read (generation 1): reading it again, try 2 of 3", result.stdout)
        self.assertEqual(self.stored_json(), {"cli": {"version": "0.7.50"}, "node": {"linux-x64": {"version": "v24"}},
                                              "pty": self.PTY})

    # A command that arrives twice does its work once: a write that landed (gcloud's own retry then saw a 412, or the run
    # was repeated) finds its change already there and is done, never "someone published meanwhile".
    def test_a_change_already_written_is_done_without_a_write(self):
        self.seed({"harness-pro": {**self.PRO, "withdrawn": ["0.1.36"]}, "commander": {"version": "0.1.17"}})
        result = self.write("fields", "harness-pro", self.value("pro.json", self.PRO), "--held", "harness-pro", "0.1.37")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn(f"{self.URI} already holds harness-pro as written (generation 1); nothing to write", result.stdout)
        self.assertNotIn("--if-generation-match", (self.store / "gcloud.log").read_text())

    # Every option ends where the next begins: a --held after --not-older is checked, never read as an entry path.
    def test_a_held_after_not_older_is_still_checked(self):
        self.seed({"cli": {"version": "0.7.50"}})
        result = self.write("keys", self.value("cli.json", {"cli": {"version": "0.7.52"}}), "--not-older", "0.7.52", "cli",
                            "--held", "cli", "0.7.51")
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn("cli holds 0.7.50, not 0.7.51", result.stderr)
        self.assertEqual(self.stored_json(), {"cli": {"version": "0.7.50"}})

    # What cannot be written back as JSON (NaN, Infinity, a number past a double), or read at all (not UTF-8, nested past
    # Python's limit), stops with a named reason and no traceback; nothing is written.
    def test_a_manifest_that_cannot_round_trip_stops_by_name(self):
        for raw in (b'{"cli": {"size": NaN}}', b'{"cli": {"size": 1e400}}', b'{"cli": "\xff"}',
                    b'{"a": ' * 5000 + b'1' + b'}' * 5000):
            with self.subTest(raw=raw[:24]):
                self.stored(self.MANIFEST).parent.mkdir(parents=True, exist_ok=True)
                self.stored(self.MANIFEST).write_bytes(raw)
                self.stored(self.MANIFEST).with_name("metadata.json.gen").write_text("1")
                result = self.write("fields", "pty", self.value("pty.json", self.PTY))
                self.assertNotEqual(result.returncode, 0, result.stdout)
                self.assertIn("is not a JSON object", result.stderr)
                self.assertNotIn("Traceback", result.stderr)
                self.assertEqual(self.stored(self.MANIFEST).read_bytes(), raw)

    # An entry that is no object is named in at most a line, whatever its size.
    def test_an_entry_that_is_no_object_is_named_briefly(self):
        self.seed({"pty": ["x" * 10] * 100000})
        result = self.write("fields", "pty", self.value("pty.json", self.PTY))
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn("the manifest's pty entry is list ['xxxxxxxxxx'", result.stderr)
        self.assertLess(len(result.stderr), 400)

    # --at names a bucket generation: with --local, a file, it is refused, never ignored.
    def test_at_with_local_is_refused(self):
        src, dst = self.values / "src.json", self.values / "dst.json"
        src.write_text("{}")
        result = subprocess.run([sys.executable, "-I", str(self.tree / "scripts/gcs_manifest.py"), "--local", str(src),
                                 str(dst), "keys", self.value("c.json", {"cli": {}}), "--at", "1"],
                                env=self.env, capture_output=True, text=True, timeout=60)
        self.assertEqual(result.returncode, 2, result.stdout)
        self.assertFalse(dst.exists())

    # A failed dry-run merge leaves its destination as it was.
    def test_a_dry_run_that_stops_leaves_its_destination_alone(self):
        src, dst = self.values / "src.json", self.values / "dst.json"
        src.write_text('{"pty": "corrupt"}')
        dst.write_text("before")
        result = subprocess.run([sys.executable, "-I", str(self.tree / "scripts/gcs_manifest.py"), "--local", str(src),
                                 str(dst), "fields", "pty", self.value("pty.json", self.PTY)],
                                env=self.env, capture_output=True, text=True, timeout=60)
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertEqual(dst.read_text(), "before")

    # --at <generation>: the fail-closed write of the repoint and the Desktop release (#5434). It writes only over the
    # generation its caller read and checked; another writer in between stops it, read again never, and nothing is
    # written.
    def test_at_writes_over_the_generation_given(self):
        self.seed({"cli": {"version": "0.7.50"}})
        result = self.write("fields", "pty", self.value("pty.json", self.PTY), "--at", "1")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.stored_json(), {"cli": {"version": "0.7.50"}, "pty": self.PTY})
        write = [line for line in (self.store / "gcloud.log").read_text().splitlines()
                 if line.startswith("storage cp ") and line.endswith(self.URI)]
        self.assertEqual(len(write), 1)
        # Its flags before its two paths, as gcloud reads either way and repoint's tests read the destination last.
        self.assertTrue(write[0].startswith("storage cp --if-generation-match=1 --content-type=application/json"), write)

    def test_at_stops_on_another_writer_in_between_and_never_reads_again(self):
        self.seed({"cli": {"version": "0.7.50"}})
        result = self.write("fields", "pty", self.value("pty.json", self.PTY), "--at", "1",
                            STORE_RACE="1", STORE_RACE_KEY="node", STORE_RACE_VALUE='{"linux-x64": {"version": "v24"}}')
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn(f"{self.URI} changed since it was read (generation 1); nothing was written", result.stderr)
        self.assertNotIn("reading it again", result.stdout)
        self.assertEqual(self.stored_json(), {"cli": {"version": "0.7.50"}, "node": {"linux-x64": {"version": "v24"}}})

    def test_at_stops_when_its_generation_is_already_gone(self):
        self.seed({"cli": {"version": "0.7.50"}})
        self.stored(self.MANIFEST).with_name("metadata.json.gen").write_text("2")
        result = self.write("fields", "pty", self.value("pty.json", self.PTY), "--at", "1")
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn(f"{self.URI} changed since it was read (generation 1); nothing was written", result.stderr)
        self.assertEqual(self.stored_json(), {"cli": {"version": "0.7.50"}})

    # A command that arrives twice does its work once, the pinned write too (#5434): when gcloud's own retry is told 412
    # after its first try landed, the manifest already holds the change, and the write is done, never "nothing written".
    def test_at_counts_a_write_that_landed_before_its_412_as_done(self):
        self.seed({"cli": {"version": "0.7.50"}})
        result = self.write("fields", "pty", self.value("pty.json", self.PTY), "--at", "1", STORE_LAND_THEN_412="1")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn(f"{self.URI} already holds pty as written", result.stdout)
        self.assertEqual(self.stored_json(), {"cli": {"version": "0.7.50"}, "pty": self.PTY})

    # An entry whose version is null is no release: --not-older refuses it, as runtimeManifest.mjs did, never passes it.
    def test_not_older_refuses_a_null_version(self):
        self.seed({"cli": {"version": None}})
        result = self.write("keys", self.value("cli.json", {"cli": {"version": "0.7.52"}}), "--not-older", "0.7.52", "cli")
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn("the published None (cli) is no release version", result.stderr)
        self.assertEqual(self.stored_json(), {"cli": {"version": None}})

    # --check --preview <file>: a dry run of a publish that reads the bucket gets the manifest it would write, from the
    # one pre-read, and nothing goes to the bucket (#5434).
    def test_check_previews_the_manifest_it_would_write(self):
        self.seed({"cli": {"version": "0.7.50"}, "pty": {"win32-arm64": {"version": "1.2.2"}}})
        preview = self.values / "preview.json"
        result = self.write("fields", "pty", self.value("pty.json", self.PTY), "--preview", str(preview), check=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(preview.read_text()), {"cli": {"version": "0.7.50"},
                                                           "pty": {"win32-arm64": {"version": "1.2.2"}, **self.PTY}})
        self.assertEqual(self.stored_json(), {"cli": {"version": "0.7.50"}, "pty": {"win32-arm64": {"version": "1.2.2"}}})
        result = self.write("fields", "pty", self.value("pty.json", self.PTY), "--preview", str(preview))
        self.assertEqual(result.returncode, 2, result.stdout)   # only with --check: a write previews nothing

    # --not-older, the one downgrade check (runtimeManifest.mjs newer's cases, #5434): a release older than one an entry
    # it names was published at is refused; the same, a newer one and a prerelease of a newer one pass, as does an entry
    # not there; a published version that reads as no release is refused, never passed over.
    def test_not_older_refuses_only_an_older_release(self):
        src = self.values / "src.json"
        src.write_text(json.dumps({"cli": {"version": "1.2.10"}, "pty": {"win32-x64": {"version": "0.4.18"}}}))
        def run(version, *paths):
            return subprocess.run([sys.executable, "-I", str(self.tree / "scripts/gcs_manifest.py"), "--local", str(src),
                                   str(self.values / "dst.json"), "keys", self.value("x.json", {"x": {}}),
                                   "--not-older", version, *paths], env=self.env, capture_output=True, text=True,
                                  timeout=60)
        for version, path in (("1.2.3", "cli"), ("1.1.99", "cli"), ("0.4.17", "pty.win32-x64")):
            with self.subTest(version=version, path=path):
                result = run(version, path)
                self.assertEqual(result.returncode, 1, result.stdout)
                self.assertIn(f"{version} is older than the published", result.stderr)
        for version, path in (("1.2.10", "cli"), ("1.3.0", "cli"), ("0.4.19-dev.win1", "pty.win32-x64"),
                              ("0.4.18", "pty.win32-x64"), ("0.1.0", "pty.win32-arm64"), ("0.1.0", "node")):
            with self.subTest(version=version, path=path):
                result = run(version, path)
                self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(run("1.2.10", "cli", "pty.win32-x64").returncode, 0)
        self.assertEqual(run("0.4.18", "cli", "pty.win32-x64").returncode, 1)
        src.write_text(json.dumps({"cli": {"version": "1.3"}}))
        self.assertIn("the published 1.3 (cli) is no release version", run("1.2.3", "cli").stderr)

    # A dry run merges and checks the same way, file to file, and touches no bucket.
    def test_a_dry_run_merges_file_to_file_with_the_same_merge(self):
        src, dst = self.values / "src.json", self.values / "dst.json"
        src.write_text('{"cli": {"version": "0.7.50"}, "pty": {"win32-arm64": {"version": "1.2.2"}}}')
        result = subprocess.run([sys.executable, "-I", str(self.tree / "scripts/gcs_manifest.py"), "--local", str(src),
                                 str(dst), "fields", "pty", self.value("pty.json", self.PTY)],
                                env=self.env, capture_output=True, text=True, timeout=60)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(dst.read_text()), {"cli": {"version": "0.7.50"},
                                                       "pty": {"win32-arm64": {"version": "1.2.2"}, **self.PTY}})
        self.assertFalse((self.store / "gcloud.log").exists())

    def test_a_change_that_names_nothing_or_reads_as_no_object_is_refused_before_any_read(self):
        for change in ([], ["keys"], ["fields", "pty", self.value("list.json", [1])],
                       ["keys", self.value("cli.json", {"cli": {"version": "1"}}), "--not-older"], ["delete", "cli"],
                       ["keys", self.value("flat.json", {"cli": "1.2.3"})], ["keys", self.value("c.json", {"cli": {}}), "--held", "cli"],
                       ["keys", self.value("c.json", {"cli": {}}), "--held", "cli", "x.y"],
                       ["fields", "pty.win32-x64", self.value("pty.json", self.PTY)],
                       ["keys", self.value("c.json", {"cli": {}}), "--not-older", "1.2.3", "-cli"],
                       ["keys", self.value("c.json", {"cli": {}}), "--at", "x"],
                       ["keys", self.value("nan.json", {"cli": {"size": float("nan")}})],
                       ["keys", self.value("c.json", {"cli": {}}), "--at", "-1"]):
            with self.subTest(change=change):
                result = self.write(*change)
                self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
        self.assertFalse((self.store / "gcloud.log").exists())

if __name__ == "__main__":
    unittest.main()

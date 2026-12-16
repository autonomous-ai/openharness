"""The Linux build packages with no credential, and the upload runs with no key, against fake tools."""
import base64
import hashlib
import json
import os
from pathlib import Path
import platform
import shutil
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
PACKAGE = ROOT / "desktop/scripts/package-desktop-linux.sh"
UPLOAD = ROOT / "desktop/scripts/upload-desktop-linux.sh"
VERSION = "1.2.3"
SCRATCH = "harness/desktop/.ci/77-1"
CDN = "https://cdn.example.test"
ARCHES = ("x64", "arm64")

# A bucket: records each call, and keeps each object as uploaded-<its name>, generation 1 once written.
FAKE_GCLOUD = f"#!{sys.executable} -I\n" + r"""import json, os, shutil, sys
from pathlib import Path
root = Path(os.environ["FAKE_ROOT"])
args = sys.argv[1:]
with (root / "gcloud.log").open("a") as log:
    log.write(" ".join(args) + "\n")
def stored(uri):
    return root / ("uploaded-" + uri.split("#")[0].rsplit("/", 1)[-1])
if args[:3] == ["storage", "objects", "describe"]:
    if not stored(args[3]).exists():
        sys.exit(f"ERROR: (gcloud.storage.objects.describe) {args[3]} not found: 404.")
    print(json.dumps({"generation": "1", "size": stored(args[3]).stat().st_size}))
elif args[:2] == ["storage", "cat"]:
    sys.stdout.buffer.write(stored(args[2]).read_bytes())
elif args[:2] == ["storage", "cp"]:
    source, target = [arg for arg in args[2:] if not arg.startswith("--")]
    if "--if-generation-match=0" in args and stored(target).exists():
        sys.exit("HTTPError 412: At least one of the pre-conditions you specified did not hold.")
    shutil.copyfile(source, stored(target))
else:
    sys.exit(91)
"""


def minisign_text(name):
    return (f"untrusted comment: signature from minisign secret key\nRUQ{name}\n"
            f"trusted comment: timestamp:1\tfile:{name}\tdesktop-version:{VERSION}\nZmFrZQ==\n")


class UploadTest(unittest.TestCase):
    def setUp(self):
        self.root = Path(tempfile.mkdtemp(prefix="linux-upload-"))
        self.addCleanup(shutil.rmtree, self.root, True)
        self.release = self.root / "linux-release"
        self.release.mkdir()
        self.add_shape("Tim")
        fakes = self.root / "bin"
        fakes.mkdir()
        (fakes / "gcloud").write_text(FAKE_GCLOUD)
        (fakes / "gcloud").chmod(0o755)
        self.env = {name: value for name, value in os.environ.items()
                    if name not in ("ARTIFACT_PREFIX", "SCRATCH_PREFIX", "CDN_ASSET_BASE_URL", "GCS_BUCKET")}
        self.env.update(PATH=f"{fakes}:{os.environ['PATH']}", FAKE_ROOT=str(self.root), GCS_BUCKET="fixture-bucket",
                        ARTIFACT_PREFIX=f"harness/desktop/{VERSION}", SCRATCH_PREFIX=SCRATCH, CDN_ASSET_BASE_URL=CDN)

    def add_shape(self, app):
        """The bridge's Harness-shaped AppImages are copies of Tim's bytes, each signed for its own file name."""
        for arch in ARCHES:
            name = f"{app}-linux-{arch}.AppImage"
            data = f"AppImage bytes for {arch}\n".encode()
            (self.release / name).write_bytes(data)
            (self.release / f"{name}.sha256").write_text(f"{hashlib.sha256(data).hexdigest()}  {name}\n")
            (self.release / f"{name}.sig").write_text(base64.b64encode(minisign_text(name).encode()).decode() + "\n")

    def run_upload(self, *flags, **env):
        return subprocess.run(["bash", str(UPLOAD), VERSION, str(self.release), *flags], env=dict(self.env, **env),
                              capture_output=True, text=True, timeout=30)

    def calls(self):
        log = self.root / "gcloud.log"
        return log.read_text().splitlines() if log.exists() else []

    def copies(self):
        return [call for call in self.calls() if call.startswith("storage cp ")]

    def assert_refused(self, result, reason):
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(reason, result.stderr)
        self.assertIn("nothing was uploaded", result.stderr)
        self.assertEqual(self.calls(), [])

    def test_uploads_both_appimages_create_only_and_writes_each_part_with_its_signature(self):
        result = self.run_upload()
        self.assertEqual(result.returncode, 0, result.stderr)
        calls = self.copies()
        self.assertEqual(len(calls), 4)
        for call in calls:
            self.assertIn("--if-generation-match=0", call)
        self.assert_uploaded(calls, "Tim", "tim", "")
        # The parts follow the files, so a failed upload leaves no part naming bytes that are not there.
        self.assertTrue(all(call.split()[3].endswith(".AppImage") for call in calls[:2]), calls)
        self.assertFalse(any("Harness" in call or "harness-linux" in call for call in calls), calls)

    def assert_uploaded(self, calls, app, key_prefix, part_prefix):
        for arch in ARCHES:
            name = f"{app}-linux-{arch}.AppImage"
            upload = next(call for call in calls if f"gs://fixture-bucket/harness/desktop/{VERSION}/{name}" in call.split())
            self.assertIn("--cache-control=public, max-age=31536000, immutable", upload)
            data = (self.release / name).read_bytes()
            self.assertEqual((self.root / f"uploaded-{name}").read_bytes(), data)
            part_name = f"{part_prefix}linux-{arch}.json"
            part_call = next(call for call in calls if f"gs://fixture-bucket/{SCRATCH}/{part_name}" in call.split())
            self.assertIn("--cache-control=no-cache, no-store, must-revalidate", part_call)
            self.assertIn("--content-type=application/json", part_call)
            part = json.loads((self.root / f"uploaded-{part_name}").read_text())
            self.assertEqual(part, {f"{key_prefix}-linux-{arch}": {
                "version": VERSION,
                "url": f"{CDN}/harness/desktop/{VERSION}/{name}",
                "sha256": hashlib.sha256(data).hexdigest(),
                "size": len(data),
                "signature": (self.release / f"{name}.sig").read_text().strip(),
            }})

    def test_the_bridge_also_uploads_harness_shaped_appimages_on_the_old_keys(self):
        self.add_shape("Harness")
        result = self.run_upload("--bridge")
        self.assertEqual(result.returncode, 0, result.stderr)
        calls = self.copies()
        self.assertEqual(len(calls), 8)
        self.assert_uploaded(calls, "Tim", "tim", "")
        self.assert_uploaded(calls, "Harness", "desktop", "harness-")
        self.assertTrue(all(call.split()[3].endswith(".AppImage") for call in calls[:4]), calls)

    def test_the_bridge_without_harness_shaped_appimages_uploads_nothing(self):
        self.assert_refused(self.run_upload("--bridge"), "Harness-linux-x64.AppImage is missing")
        result = self.run_upload("--other")
        self.assertEqual(result.returncode, 2)
        self.assertIn("usage:", result.stderr)
        self.assertEqual(self.calls(), [])

    def test_a_rerun_with_the_same_files_skips_every_upload(self):
        self.assertEqual(self.run_upload().returncode, 0)
        result = self.run_upload()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.count(">> already uploaded: gs://fixture-bucket/"), 4, result.stdout)
        self.assertEqual(len(self.copies()), 4)

    def test_a_rerun_with_a_changed_appimage_fails_naming_it_and_overwrites_nothing(self):
        self.assertEqual(self.run_upload().returncode, 0)
        name = "Tim-linux-x64.AppImage"
        data = b"AppImage bytes for x64, built again\n"
        (self.release / name).write_bytes(data)
        (self.release / f"{name}.sha256").write_text(f"{hashlib.sha256(data).hexdigest()}  {name}\n")
        result = self.run_upload()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(f"error: gs://fixture-bucket/harness/desktop/{VERSION}/{name} already holds different bytes",
                      result.stderr)
        self.assertEqual((self.root / f"uploaded-{name}").read_bytes(), b"AppImage bytes for x64\n")

    def test_an_appimage_whose_sums_do_not_match_uploads_nothing(self):
        name = "Tim-linux-arm64.AppImage"
        cases = {
            "changed byte": lambda: (self.release / name).write_bytes(b"AppImage bytes for arm65\n"),
            # Sums that hold for the other file: `sha256sum --check` alone would pass them.
            "sums of another file": lambda: shutil.copy(self.release / "Tim-linux-x64.AppImage.sha256",
                                                        self.release / f"{name}.sha256"),
            "no sums": lambda: (self.release / f"{name}.sha256").unlink(),
        }
        for case, change in cases.items():
            with self.subTest(case=case):
                self.setUp()
                change()
                self.assert_refused(self.run_upload(), f"{name} does not match its sums")

    def test_a_missing_or_two_line_signature_uploads_nothing(self):
        def sig():  # each case's own fresh folder
            return self.release / "Tim-linux-x64.AppImage.sig"
        cases = {
            "missing": lambda: sig().unlink(),
            "two lines": lambda: sig().write_text(sig().read_text() * 2),
            "not base64": lambda: sig().write_text("not base64!\n"),
            "empty": lambda: sig().write_text(""),
        }
        for case, change in cases.items():
            with self.subTest(case=case):
                self.setUp()
                change()
                self.assert_refused(self.run_upload(), "Tim-linux-x64.AppImage.sig is not one line of base64")

    def test_a_prefix_that_is_no_releases_candidates_or_promotion_checks_uploads_nothing(self):
        for prefix in ("harness/desktop", "harness/desktop/1.2.4", "harness/staging/desktop/1.2.3",
                       "harness/desktop/1.2.3/../cli", "harness/desktop-candidates/1-1-short"):
            with self.subTest(prefix=prefix):
                self.assert_refused(self.run_upload(ARTIFACT_PREFIX=prefix), f"ARTIFACT_PREFIX '{prefix}'")
        with self.subTest(scratch="metadata"):
            self.assert_refused(self.run_upload(SCRATCH_PREFIX="harness/desktop/metadata.json"), "SCRATCH_PREFIX")


class PackageTest(unittest.TestCase):
    def test_the_build_script_holds_no_credential_and_names_no_bucket(self):
        self.assertTrue(PACKAGE.is_file(), PACKAGE)
        text = PACKAGE.read_text()
        for word in ("gcloud", "gs://", "curl", "secrets", "TAURI_SIGNING"):
            self.assertNotIn(word, text)

    @unittest.skipUnless(sys.platform.startswith("linux"), "flutter build linux runs on Linux only")
    def test_the_build_script_packages_the_bundle_with_its_sums(self):
        root = Path(tempfile.mkdtemp(prefix="linux-package-"))
        self.addCleanup(shutil.rmtree, root, True)
        desktop = root / "desktop"
        (desktop / "scripts").mkdir(parents=True)
        shutil.copy(PACKAGE, desktop / "scripts" / PACKAGE.name)
        arch = "arm64" if platform.machine() in ("aarch64", "arm64") else "x64"
        fakes = root / "bin"
        fakes.mkdir()
        # flutter writes the bundle where `flutter build linux` puts it; appimagetool archives the AppDir it is given.
        (fakes / "flutter").write_text(f"""#!/bin/sh
[ "$*" = "build linux --release" ] || exit 91
mkdir -p build/linux/{arch}/release/bundle
printf 'binary' > build/linux/{arch}/release/bundle/harness
chmod +x build/linux/{arch}/release/bundle/harness
printf 'icon' > build/linux/{arch}/release/bundle/harness.png
""")
        (fakes / "appimagetool").write_text("""#!/bin/sh
[ "$1" = --appimage-extract-and-run ] || exit 92
tar -C "$2" -cf "$3" .
""")
        for tool in ("flutter", "appimagetool"):
            (fakes / tool).chmod(0o755)
        env = dict(os.environ, PATH=f"{fakes}:{os.environ['PATH']}", APPIMAGETOOL=str(fakes / "appimagetool"))
        # Tim's AppImage; the bridge adds Harness's, a copy of the same bytes under the name old installs check.
        for flags, apps in (((), ("Tim",)), (("--bridge",), ("Harness", "Tim"))):
            with self.subTest(flags=flags):
                result = subprocess.run(["bash", str(desktop / "scripts" / PACKAGE.name), VERSION, *flags], env=env,
                                        capture_output=True, text=True, timeout=60)
                self.assertEqual(result.returncode, 0, result.stderr)
                out = desktop / "build/linux-release"
                names = [f"{app}-linux-{arch}.AppImage" for app in apps]
                self.assertEqual(sorted(path.name for path in out.iterdir()),
                                 sorted(names + [f"{name}.sha256" for name in names]))
                for name in names:
                    check = subprocess.run(["sha256sum", "--check", f"{name}.sha256"], cwd=out, capture_output=True, text=True)
                    self.assertEqual(check.returncode, 0, check.stdout + check.stderr)
                    stamped = subprocess.run(["tar", "-xOf", str(out / name), "./usr/bin/version.txt"],
                                             capture_output=True, text=True)
                    self.assertEqual(stamped.stdout, f"{VERSION}\n")
                self.assertEqual(len({(out / name).read_bytes() for name in names}), 1)


if __name__ == "__main__":
    unittest.main()

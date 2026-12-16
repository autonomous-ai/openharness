"""desktop/scripts/update-pair/pair.py: the versions, the bridge's Windows zip and the manifest the update pair serves."""
import contextlib
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
import zipfile

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("update_pair", ROOT / "desktop/scripts/update-pair/pair.py")
pair = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pair)


class VersionTests(unittest.TestCase):
    def test_a_release_tag_gives_its_version_and_the_next_patch(self):
        self.assertEqual(pair.versions("v1.4.74_desktop"), ("1.4.74", "1.4.75"))
        self.assertEqual(pair.versions("v2.0.9_desktop"), ("2.0.9", "2.0.10"))

    def test_anything_but_a_desktop_release_tag_is_refused(self):
        for tag in ("1.4.74", "v1.4.74", "v1.4.74_cli", "v1.4_desktop", "v01.4.74_desktop", "v1.4.74_desktop\n",
                    "v1.4.74-rc.1_desktop"):
            with self.subTest(tag=tag), self.assertRaises(pair.Refused):
                pair.versions(tag)


TOOL = ROOT / "desktop/scripts/harness_shaped_zip.py"


class HarnessZipTests(unittest.TestCase):
    """desktop/scripts/harness_shaped_zip.py: the one Tim→Harness Windows zip rename the release
    (upload-desktop-windows.sh --bridge) and the update pair (windows.ps1) both run."""

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.dir = Path(self.temp.name)
        spec = importlib.util.spec_from_file_location("harness_shaped_zip", TOOL)
        self.tool = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.tool)

    def tim_zip(self, names, when=(2026, 12, 15, 9, 30, 2)):
        path = self.dir / "Tim-windows-x64.zip"
        with zipfile.ZipFile(path, "w") as archive:
            for name in names:
                info = zipfile.ZipInfo(name, date_time=when)
                info.compress_type = zipfile.ZIP_DEFLATED
                archive.writestr(info, f"bytes of {name}" * 50)
            archive.writestr(zipfile.ZipInfo("app/1.4.75/data/", date_time=when), b"")
        return path

    def derive(self, source, name="Harness-windows-x64.zip"):
        result = subprocess.run([sys.executable, "-I", str(TOOL), str(source), str(self.dir / name)],
                                capture_output=True, text=True, timeout=60)
        return result, self.dir / name

    def test_only_the_launcher_and_icon_at_the_root_are_renamed(self):
        source = self.tim_zip(["Tim.exe", "Tim.ico", "current", "app/1.4.75/harness-desktop.exe",
                               "app/1.4.75/data/Tim.ico"])
        result, target = self.derive(source)
        self.assertEqual(result.returncode, 0, result.stderr)
        with zipfile.ZipFile(target) as archive, zipfile.ZipFile(source) as tim:
            self.assertEqual([info.filename for info in archive.infolist()],
                             ["Harness.exe", "Harness.ico", "current", "app/1.4.75/harness-desktop.exe",
                              "app/1.4.75/data/Tim.ico", "app/1.4.75/data/"])
            self.assertEqual(archive.read("Harness.exe"), tim.read("Tim.exe"))
            self.assertEqual(archive.read("app/1.4.75/data/Tim.ico"), tim.read("app/1.4.75/data/Tim.ico"))
            self.assertIsNone(archive.testzip())
            # Each entry's compressed bytes are the source's, copied: no zlib on any runner makes them again.
            for derived, original in zip(archive.infolist(), tim.infolist()):
                self.assertEqual((derived.compress_type, derived.compress_size, derived.CRC),
                                 (original.compress_type, original.compress_size, original.CRC))
                self.assertEqual(derived.date_time, (1980, 1, 1, 0, 0, 0))
        checked = subprocess.run([sys.executable, "-I", str(ROOT / "desktop/scripts/check-windows-zip.py"), str(target),
                                  "1.4.75", "Harness"], capture_output=True, text=True, timeout=60)
        self.assertIn(checked.stderr, ("", "error: {} has no app/1.4.75/harness_pipe_io.dll\n".format(target)))

    def test_two_derivations_of_one_zip_are_the_same_bytes_whenever_they_run(self):
        # A rerun of the release derives the zip again; put_once refuses other bytes at a versioned path.
        source = self.tim_zip(["Tim.exe", "Tim.ico", "current", "app/1.4.75/harness-desktop.exe"])
        first, a = self.derive(source, "a.zip")
        second, b = self.derive(source, "b.zip")
        self.assertEqual((first.returncode, second.returncode), (0, 0))
        self.assertEqual(a.read_bytes(), b.read_bytes())

    def test_a_zip_without_tims_names_or_already_harness_shaped_is_refused(self):
        for names in (["Harness.exe", "Harness.ico", "current"], ["Tim.exe", "current"],
                      ["Tim.exe", "Tim.ico", "Harness.exe", "current"]):
            with self.subTest(names=names):
                result, target = self.derive(self.tim_zip(names))
                self.assertEqual(result.returncode, 1)
                self.assertTrue(result.stderr.startswith("harness_shaped_zip: "), result.stderr)
                self.assertFalse(target.exists())

    def test_the_release_and_the_update_pair_run_this_one_tool_isolated(self):
        upload = (ROOT / "desktop/scripts/upload-desktop-windows.sh").read_text()
        self.assertIn('python3 -I "$REPO/desktop/scripts/harness_shaped_zip.py"', upload)
        self.assertNotIn("Harness.exe", upload.split("harness_shaped_zip.py", 1)[1].split("\n", 1)[0])
        windows = (ROOT / "desktop/scripts/update-pair/windows.ps1").read_text()
        self.assertIn("& python -I (Join-Path $desktop 'scripts\\harness_shaped_zip.py') $tim $bridge", windows)
        self.assertFalse(hasattr(pair, "harness_zip"))
        # Every Python the Windows upload runs is isolated, its heredocs too.
        self.assertNotRegex(upload, r"python3 (?!-I )")


class ManifestTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.dir = Path(self.temp.name)
        self.file = self.dir / "Harness-linux-x64.AppImage"
        self.file.write_bytes(b"an AppImage")
        self.serve = self.dir / "serve"

    def written(self):
        return json.loads((self.serve / "metadata.json").read_text())

    def test_each_os_is_offered_on_the_old_keys_alone(self):
        cases = {("macos", "arm64"): ["desktop-macos", "desktop-macos-arm64"], ("macos", "x64"): ["desktop-macos"],
                 ("windows", "x64"): ["desktop-windows-x64"], ("windows", "arm64"): ["desktop-windows-arm64"]}
        for (os_name, arch), keys in cases.items():
            with self.subTest(os=os_name, arch=arch):
                pair.manifest(os_name, arch, "1.4.75", self.file, self.serve, "http://127.0.0.1:8899")
                document = self.written()
                self.assertEqual(sorted(document), keys)
                self.assertFalse([key for key in document if key.startswith("tim-")])

    def test_the_entry_names_the_served_copy_with_its_hash_and_size(self):
        pair.manifest("windows", "x64", "1.4.75", self.file, self.serve, "http://127.0.0.1:8899")
        served = self.serve / "1.4.75" / self.file.name
        self.assertEqual(served.read_bytes(), b"an AppImage")
        self.assertEqual(self.written()["desktop-windows-x64"], {
            "version": "1.4.75", "url": "http://127.0.0.1:8899/1.4.75/Harness-linux-x64.AppImage",
            "sha256": hashlib.sha256(b"an AppImage").hexdigest(), "size": len(b"an AppImage")})

    def test_linux_carries_its_signature_and_needs_one(self):
        signature = self.dir / "Harness-linux-x64.AppImage.sig"
        signature.write_text("dW50cnVzdGVk\n")
        pair.manifest("linux", "x64", "1.4.75", self.file, self.serve, "http://127.0.0.1:8899", signature)
        self.assertEqual(self.written()["desktop-linux-x64"]["signature"], "dW50cnVzdGVk")
        with self.assertRaises(pair.Refused):
            pair.manifest("linux", "x64", "1.4.75", self.file, self.serve, "http://127.0.0.1:8899")
        with self.assertRaises(pair.Refused):
            pair.manifest("macos", "x64", "1.4.75", self.file, self.serve, "http://127.0.0.1:8899", signature)
        signature.write_text("\n")
        with self.assertRaises(pair.Refused):
            pair.manifest("linux", "x64", "1.4.75", self.file, self.serve, "http://127.0.0.1:8899", signature)

    def test_only_this_computer_serves_it_and_only_a_release_version(self):
        for base_url in ("https://storage.googleapis.com", "http://localhost:8899", "http://127.0.0.1:8899/",
                         "http://127.0.0.10:8899"):
            with self.subTest(base_url=base_url), self.assertRaises(pair.Refused):
                pair.manifest("macos", "x64", "1.4.75", self.file, self.serve, base_url)
        for version in ("1.4", "1.4.75-rc.1", "v1.4.75"):
            with self.subTest(version=version), self.assertRaises(pair.Refused):
                pair.manifest("macos", "x64", version, self.file, self.serve, "http://127.0.0.1:8899")
        with self.assertRaises(pair.Refused):
            pair.manifest("freebsd", "x64", "1.4.75", self.file, self.serve, "http://127.0.0.1:8899")


class StateTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.state = Path(self.temp.name) / "home" / ".harness" / "desktop-app-v2" / "state.json"
        self.names = Path(self.temp.name) / "names"

    def write(self, document):
        self.state.parent.mkdir(parents=True, exist_ok=True)
        self.state.write_text(json.dumps(document))

    def test_seeding_a_fresh_profile_writes_the_marker_alone_and_privately(self):
        pair.seed_state(self.state, "token-1")
        self.assertEqual(json.loads(self.state.read_text()), {"version": 1, "values": {"update-pair-marker": "token-1"}})
        self.assertEqual(self.state.stat().st_mode & 0o777, 0o600)
        self.assertEqual(sorted(path.name for path in self.state.parent.iterdir()), ["state.json"])

    def test_seeding_keeps_the_settings_already_there(self):
        self.write({"version": 1, "values": {"theme": "dark"}})
        pair.seed_state(self.state, "token-1")
        self.assertEqual(pair.read_state(self.state), {"theme": "dark", "update-pair-marker": "token-1"})

    def test_settings_that_kept_the_marker_and_every_name_pass(self):
        self.write({"version": 1, "values": {"theme": "dark", "update-pair-marker": "token-1"}})
        pair.state_keys(self.state, self.names)
        self.assertEqual(self.names.read_text(), "theme\nupdate-pair-marker\n")
        self.write({"version": 1, "values": {"theme": "light", "machine": "x", "update-pair-marker": "token-1"}})
        self.assertEqual(pair.check_state(self.state, "token-1", self.names), 2)

    def test_a_lost_marker_or_setting_fails_naming_no_value(self):
        self.write({"version": 1, "values": {"secret-ish": "s3cr3t", "update-pair-marker": "token-1"}})
        pair.state_keys(self.state, self.names)
        self.write({"version": 1, "values": {"secret-ish": "s3cr3t"}})
        with self.assertRaisesRegex(pair.Refused, "lost the run's marker"):
            pair.check_state(self.state, "token-1", self.names)
        self.write({"version": 1, "values": {"update-pair-marker": "token-1"}})
        with self.assertRaises(pair.Refused) as refused:
            pair.check_state(self.state, "token-1", self.names)
        self.assertIn("lost 1 of 2 settings: secret-ish", str(refused.exception))
        self.assertNotIn("s3cr3t", str(refused.exception))

    def test_a_file_the_app_did_not_write_is_refused(self):
        for text in ("not json", "[]", '{"version": 2, "values": {}}', '{"version": 1, "values": []}'):
            with self.subTest(text=text):
                self.state.parent.mkdir(parents=True, exist_ok=True)
                self.state.write_text(text)
                with self.assertRaises(pair.Refused):
                    pair.seed_state(self.state, "token-1")


class CommandLineTests(unittest.TestCase):
    def run_main(self, *argv):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = pair.main(list(argv))
        return code, out.getvalue(), err.getvalue()

    def test_versions_prints_lines_a_workflow_appends_to_its_outputs(self):
        self.assertEqual(self.run_main("versions", "v1.4.74_desktop"), (0, "old=1.4.74\nnew=1.4.75\n", ""))

    def test_a_refusal_is_one_line_and_exit_1_and_a_wrong_call_is_usage_and_exit_2(self):
        code, out, err = self.run_main("versions", "main")
        self.assertEqual((code, out), (1, ""))
        self.assertEqual(err, "pair: 'main' is not a desktop release tag, vX.Y.Z_desktop\n")
        code, _, err = self.run_main("serve")
        self.assertEqual(code, 2)
        self.assertIn("pair.py versions", err)


if __name__ == "__main__":
    unittest.main()

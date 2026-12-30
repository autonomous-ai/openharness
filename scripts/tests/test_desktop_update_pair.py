"""desktop/scripts/update-pair/: the versions and the manifest pair.py serves, and the Tim-to-Tim shape of each OS's run."""
import contextlib
import hashlib
import importlib.util
import io
import json
from pathlib import Path, PurePosixPath
import re
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("update_pair", ROOT / "desktop/scripts/update-pair/pair.py")
pair = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pair)


class VersionTests(unittest.TestCase):
    def test_a_release_tag_gives_its_version_and_the_next_patch(self):
        self.assertEqual(pair.versions("v1.4.77_desktop"), ("1.4.77", "1.4.78"))
        self.assertEqual(pair.versions("v1.5.0_desktop"), ("1.5.0", "1.5.1"))
        self.assertEqual(pair.versions("v2.0.9_desktop"), ("2.0.9", "2.0.10"))

    # The pair is Tim to Tim: a release before the bridge, 1.4.77, is Harness, which installs and updates otherwise.
    def test_a_release_before_the_bridge_is_refused(self):
        for tag in ("v1.4.76_desktop", "v1.4.9_desktop", "v1.3.99_desktop", "v0.9.100_desktop"):
            with self.subTest(tag=tag), self.assertRaisesRegex(pair.Refused, r"older than v1\.4\.77_desktop"):
                pair.versions(tag)
        workflow = (ROOT / ".github/workflows/desktop-update-pair.yml").read_text()
        self.assertIn("v1.4.77_desktop or newer", workflow)
        self.assertIn("v1.4.77_desktop", (UPDATE_PAIR / "README.md").read_text())

    def test_anything_but_a_desktop_release_tag_is_refused(self):
        for tag in ("1.4.74", "v1.4.74", "v1.4.74_cli", "v1.4_desktop", "v01.4.74_desktop", "v1.4.74_desktop\n",
                    "v1.4.74-rc.1_desktop"):
            with self.subTest(tag=tag), self.assertRaises(pair.Refused):
                pair.versions(tag)


UPDATE_PAIR = ROOT / "desktop/scripts/update-pair"


def script(name):
    """A script of the update pair, its comment lines left out, so a comment's words are never taken for its code."""
    return "".join(line for line in (UPDATE_PAIR / name).read_text().splitlines(keepends=True)
                   if not line.lstrip().startswith("#"))


class ShapeTests(unittest.TestCase):
    """The pair is Tim to Tim: N-1 is the newest release (a Tim build since the bridge, 1.4.77), installed as Tim, and
    N is this branch's Tim, served on the tim-* keys. Nothing of the bridge's Harness-to-Tim move is left."""

    def test_nothing_of_the_bridge_is_left(self):
        self.assertFalse((ROOT / "desktop/scripts/harness_shaped_zip.py").exists())
        for name in ("macos.sh", "linux.sh", "lib.sh", "windows.ps1", "pair.py", "drive_old_updater.dart"):
            text = (UPDATE_PAIR / name).read_text()
            # Xcode still names the build Harness.app; nothing installs or looks for one.
            for word in ("--bridge", "harness_shaped_zip", "desktop-macos", "desktop-linux-x64", "desktop-linux-arm64",
                         '"desktop-linux-"', "desktop-windows",
                         "/Applications/Harness", "APPS/Harness", "Harness.AppImage", "Harness.exe", "Harness.lnk",
                         "Programs\\Harness", "install move", "MOVE_WAIT", "MoveWait"):
                with self.subTest(script=name, word=word):
                    self.assertNotIn(word, text)

    def test_macos_installs_tim_app_in_the_dock_and_updates_it_in_place(self):
        text = script("macos.sh")
        self.assertIn('TIM="$APPS/Tim.app"', text)
        self.assertIn('ditto "$built" "$out/n1/Tim.app"', text)
        # N as a release zips it: Tim.app at the top.
        self.assertIn("ditto -c -k --sequesterRsrc --keepParent Tim.app", text)
        self.assertIn('"$out/dock" add "$TIM"', text)
        self.assertIn('drive "$old" "$TIM" "$pid"', text)
        self.assertIn('! -e "$TIM.prev"', text)
        self.assertIn('waits "$UPDATE_WAIT" updated', text)
        self.assertIn('dock_leads_to "$TIM"', text)
        self.assertIn("check_settings", text)

    def test_windows_installs_tim_exe_into_programs_tim_and_keeps_every_entry_tims(self):
        text = script("windows.ps1")
        self.assertIn("$timRoot = Join-Path $programs 'Tim'", text)
        self.assertIn("(Join-Path $extracted 'Tim.exe') -ArgumentList '--install'", text)
        self.assertIn("$env:UPDATE_PAIR_INSTALL = $timRoot", text)
        self.assertIn("Wait-Until $UpdateWait { Updated $newVersion }", text)
        for name in ("'Tim.exe', 'Tim.ico', 'current'", "(Pointer 'previous') -ne $oldVersion",
                     "Expect-Link (Join-Path $startMenu 'Tim.lnk')", "Expect-Link $desktopLink $timLauncher",
                     "Expect-Link $pinnedLink $timLauncher", "Notepad.lnk was changed", "DisplayName = 'Tim'",
                     "harness:// opens", "check-state"):
            with self.subTest(check=name):
                self.assertIn(name, text)
        self.assertIn("check-windows-zip.py') $zip $newVersion", text)

    def test_linux_installs_tim_appimage_as_the_website_does_and_updates_it_in_place(self):
        text = script("linux.sh")
        self.assertIn('TIM="$OPT/Tim.AppImage"', text)
        self.assertIn('ENTRY="$HOME/.local/share/applications/harness.desktop"', text)
        for line in ("Name=Tim", "Exec=$TIM %u", "MimeType=x-scheme-handler/harness;", "StartupWMClass=com.autonomous.harness"):
            with self.subTest(line=line):
                self.assertIn(f"\n{line}\n", text)
        self.assertIn('cp "$old/desktop/build/linux-release/Tim-linux-$arch.AppImage" "$out/n1/Tim.AppImage"', text)
        self.assertIn('bash "$desktop/scripts/sign-desktop-linux.sh" "$new_version" "$work/release" >', text)
        self.assertIn('drive "$old" "$TIM" "$pid"', text)
        self.assertIn('! -e "$TIM.prev"', text)
        self.assertIn('["tim-linux-" + sys.argv[2]]', text)

    # The driver changes the installed app, in the real home. The guard that a flutter_test_config.dart installs refuses
    # that, and Flutter takes the config of the test's folder or of any above it, up to desktop/ (#6473).
    def test_the_driver_runs_where_no_test_config_applies(self):
        places = {
            "lib.sh": (r'drive_old_updater\.dart" "\$old/desktop/([^"]+)"', r"flutter test --no-pub (\S+)"),
            "windows.ps1": (r"drive_old_updater\.dart'\) -Destination \(Join-Path \$Old 'desktop\\([^']+)'\)",
                            r"-ArgumentList 'test --no-pub ([^']+)'"),
        }
        for name, (copied, run) in places.items():
            with self.subTest(script=name):
                text = script(name)
                [place] = re.findall(copied, text)
                self.assertEqual(re.findall(run, text), [place])
                path = PurePosixPath(place.replace("\\", "/"))
                self.assertNotEqual(path.parts[0], "test")
                for folder in path.parents:
                    self.assertFalse((ROOT / "desktop" / folder / "flutter_test_config.dart").exists(), folder)

    # Nothing guards a home there, so the driver has one of its own. N-1's swap must still start Tim with the person's:
    # the environment it gets is kept before the home changes, and the script keeps its own.
    def test_only_the_driver_has_a_home_in_the_runs_folder(self):
        steps = {
            "lib.sh": ['mkdir -p "$out/driver-home"', 'env -0 >"$out/environment"', "if ! (\n",
                       'export HOME="$out/driver-home" UPDATE_PAIR_OUT="$out"\n', "flutter test --no-pub",
                       ') >"$logs/drive.log"'],
            "windows.ps1": ["$driverHome = Join-Path $Out 'driver-home'", "[IO.File]::WriteAllText($environment,",
                            "$env:UPDATE_PAIR_OUT = $Out\n", "$ownHome, $ownProfile = $env:HOME, $env:USERPROFILE\n",
                            "try {\n", "$env:HOME = $driverHome\n", "$env:USERPROFILE = $driverHome\n",
                            "Start-Process -FilePath (Get-Command flutter).Source", "} finally {\n",
                            "$env:HOME = $ownHome\n", "$env:USERPROFILE = $ownProfile\n", "$drive.WaitForExit("],
        }
        for name, wanted in steps.items():
            with self.subTest(script=name):
                text, at = script(name), 0
                for step in wanted:
                    self.assertIn(step, text[at:])
                    at = text.index(step, at) + len(step)
        self.assertEqual(len(re.findall(r"\bHOME=", script("lib.sh"))), 1)
        self.assertEqual(len(re.findall(r"\$env:(?:HOME|USERPROFILE) = ", script("windows.ps1"))), 4)

    def test_every_wait_has_its_deadline(self):
        lib = script("lib.sh")
        self.assertIn("APP_WAIT=90\nUPDATE_WAIT=240\n", lib)
        self.assertIn("((SECONDS < deadline)) || return 1", lib)
        self.assertIn("$UpdateWait = 240", script("windows.ps1"))

    def test_the_workflow_says_tim_to_tim(self):
        workflow = (ROOT / ".github/workflows/desktop-update-pair.yml").read_text()
        self.assertIn("run-name: Desktop update pair from ${{ inputs.old_tag || 'the newest release' }}\n", workflow)
        self.assertIn("installed Tim", workflow)
        self.assertIn("tim-* keys", workflow)
        self.assertNotIn("bridge", workflow.lower())
        self.assertNotIn("desktop-* keys", workflow)


class ManifestTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.dir = Path(self.temp.name)
        self.file = self.dir / "Tim-linux-x64.AppImage"
        self.file.write_bytes(b"an AppImage")
        self.serve = self.dir / "serve"

    def written(self):
        return json.loads((self.serve / "metadata.json").read_text())

    def test_each_os_is_offered_on_tims_keys_alone_as_tims_updater_reads_them(self):
        cases = {("macos", "arm64"): ["tim-macos", "tim-macos-arm64"], ("macos", "x64"): ["tim-macos"],
                 ("linux", "x64"): ["tim-linux-x64"], ("linux", "arm64"): ["tim-linux-arm64"],
                 ("windows", "x64"): ["tim-windows-x64"], ("windows", "arm64"): ["tim-windows-arm64", "tim-windows-x64"]}
        signature = self.dir / "sig"
        signature.write_text("dW50cnVzdGVk\n")
        for (os_name, arch), keys in cases.items():
            with self.subTest(os=os_name, arch=arch):
                pair.manifest(os_name, arch, "1.4.78", self.file, self.serve, "http://127.0.0.1:8899",
                              *([signature] if os_name == "linux" else []))
                document = self.written()
                self.assertEqual(sorted(document), keys)
                self.assertFalse([key for key in document if key.startswith("desktop-")])

    def test_the_entry_names_the_served_copy_with_its_hash_and_size(self):
        pair.manifest("windows", "x64", "1.4.78", self.file, self.serve, "http://127.0.0.1:8899")
        served = self.serve / "1.4.78" / self.file.name
        self.assertEqual(served.read_bytes(), b"an AppImage")
        self.assertEqual(self.written()["tim-windows-x64"], {
            "version": "1.4.78", "url": "http://127.0.0.1:8899/1.4.78/Tim-linux-x64.AppImage",
            "sha256": hashlib.sha256(b"an AppImage").hexdigest(), "size": len(b"an AppImage")})

    def test_linux_carries_its_signature_and_needs_one(self):
        signature = self.dir / "Tim-linux-x64.AppImage.sig"
        signature.write_text("dW50cnVzdGVk\n")
        pair.manifest("linux", "x64", "1.4.75", self.file, self.serve, "http://127.0.0.1:8899", signature)
        self.assertEqual(self.written()["tim-linux-x64"]["signature"], "dW50cnVzdGVk")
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
        self.assertEqual(self.run_main("versions", "v1.4.77_desktop"), (0, "old=1.4.77\nnew=1.4.78\n", ""))

    def test_a_refusal_is_one_line_and_exit_1_and_a_wrong_call_is_usage_and_exit_2(self):
        code, out, err = self.run_main("versions", "main")
        self.assertEqual((code, out), (1, ""))
        self.assertEqual(err, "pair: 'main' is not a desktop release tag, vX.Y.Z_desktop\n")
        code, _, err = self.run_main("serve")
        self.assertEqual(code, 2)
        self.assertIn("pair.py versions", err)


if __name__ == "__main__":
    unittest.main()

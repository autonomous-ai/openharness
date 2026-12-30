"""Run the build coordinator and the signing script with disposable toolchain/publication processes.

These cover orchestration, failure isolation and what is signed with what. Real signing, renderer pins,
universal binaries, notarization and downloads are checked by the internal build.
"""
import contextlib
import importlib.util
import io
import json
import os
from pathlib import Path
import plistlib
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("macos_variants", ROOT / "desktop/scripts/build-macos-variants.py")
variants = importlib.util.module_from_spec(spec)
spec.loader.exec_module(variants)


class MacOSVariantTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.desktop = Path(self.temp.name) / "desktop with spaces"
        scripts = self.desktop / "scripts"
        scripts.mkdir(parents=True)
        self.bin = self.desktop / "tools"
        self.bin.mkdir()
        (self.bin / "variant.py").write_text('''import os,sys
from pathlib import Path
variant,version,*args=sys.argv[1:]
if "--no-build" in args:
    app=Path(os.environ["APP_BUNDLE"])
    assert app.joinpath("version").read_text()==version
    app.joinpath("renderer").write_text(variant)
else:
    if os.environ.get("COORDINATOR_FAIL")=="build":sys.exit(4)
    assert variant=="apple-silicon" and "--unsigned" in args and "--build-only" not in args
    counter=Path("compile-count")
    counter.write_text(str(int(counter.read_text())+1) if counter.exists() else "1")
    Path("build-args.json").write_text(__import__("json").dumps(args))
    if not os.environ.get("COORDINATOR_NO_PROFILE"):
        profile=next(arg.split("=",1)[1] for arg in args if arg.startswith("--performance-measurement-file="))
        Path(profile).write_text(__import__("json").dumps({"targets":[{"name":"release_macos_bundle_flutter_assets","elapsedMilliseconds":1234,"skipped":False,"succeeded":True}]}))
    app=Path("build/macos/Build/Products/Release/Harness.app")
    app.mkdir(parents=True,exist_ok=True)
    app.joinpath("version").write_text(version)
    app.joinpath("payload").write_text("shared compiled bytes")
print("variant ready")
''')
        (self.bin / "upload.py").write_text('''import json,os,sys,time
from pathlib import Path
assert sys.argv[1]=="--no-build"
version,mode=sys.argv[2:]
app=Path(os.environ["APP_BUNDLE"])
assert app.name=="Harness.app" and app.joinpath("version").read_text()==version
variant=app.joinpath("renderer").read_text()
# upload-desktop.sh packages Tim.app alone: no shape to choose.
assert "APP_NAME" not in os.environ
name="Tim"
runs=[v+"-"+name for v in ("intel","apple-silicon")]
Path(variant+"-"+name+mode).touch()
deadline=time.monotonic()+2
# Every package and every upload of one phase run side by side.
while not all(Path(run+mode).exists() for run in runs):
    if time.monotonic()>deadline:raise RuntimeError("packages did not overlap")
    time.sleep(.01)
if mode=="--no-upload":
    if os.environ.get("COORDINATOR_FAIL")==variant+"-package":sys.exit(8)
    Path(os.environ["OUTPUT_DIR"]).mkdir(parents=True,exist_ok=True)
    for extension in ("zip","dmg"):
        Path(os.environ["OUTPUT_DIR"],name+"-macos-"+version+"."+extension).write_text(app.joinpath("payload").read_text())
    Path(variant+"-"+name+"-packaged").touch()
    print("packaged fixture")
    sys.exit(0)
assert mode=="--upload-packaged", mode
# Nothing uploads before every package has packaged.
assert all(Path(run+"-packaged").exists() for run in runs)
record={key:os.environ[key] for key in ("APP_BUNDLE","OUTPUT_DIR","OTA_KEY","DMG_KEY","GCS_PATH","DMG_GCS_PATH","METADATA_PATH")}
Path(variant+"-"+name+"-publication.json").write_text(json.dumps(record))
if os.environ.get("COORDINATOR_FAIL")==variant:sys.exit(7)
print("published fixture")
''')
        for script, tool in (("publish-macos-variant.sh", "variant.py"), ("upload-desktop.sh", "upload.py")):
            (scripts / script).write_text(f'exec "{sys.executable}" tools/{tool} "$@"\n')
        ditto = self.bin / "ditto"
        ditto.write_text(f"#!{sys.executable} -I\nimport shutil,sys\nargs=sys.argv[1:]\nif args[0]=='--clone':args.pop(0)\nshutil.copytree(*args)\n")
        ditto.chmod(0o755)
        self.environment = mock.patch.dict(os.environ, PATH=str(self.bin) + os.pathsep + os.environ["PATH"])
        self.environment.start()
        self.addCleanup(self.environment.stop)
        self.output = self.desktop / "build/macos-variants"

    def run_build(self, *options):
        with mock.patch.object(variants, "DESKTOP", self.desktop):
            result = variants.main(["1.2.3", *options])
        receipt = json.loads((self.output / "timing.json").read_text())
        return result, receipt

    def test_builds_once_and_derives_independent_renderer_bundles(self):
        result, receipt = self.run_build("--dart-define=PRIVATE_FIXTURE=do-not-record-this")
        self.assertEqual(result, 0, receipt)
        self.assertEqual((self.desktop / "compile-count").read_text(), "1")
        self.assertIn("--dart-define=PRIVATE_FIXTURE=do-not-record-this", json.loads((self.desktop / "build-args.json").read_text()))
        self.assertNotIn("do-not-record-this", json.dumps(receipt))
        self.assertEqual(receipt["flutter_build"], dict(status="recorded", targets=[dict(
            name="release_macos_bundle_flutter_assets", elapsedMilliseconds=1234, skipped=False, succeeded=True)]))
        for variant in variants.VARIANTS:
            app = self.output / variant / "Harness.app"
            self.assertEqual((app / "renderer").read_text(), variant)
            self.assertEqual((app / "payload").read_text(), "shared compiled bytes")
        self.assertFalse((self.desktop / "build/macos/Build/Products/Release/Harness.app/renderer").exists())
        self.assertFalse(list(self.desktop.glob("*-publication.json")), "build-only published artifacts")

    def test_profiling_never_reuses_a_previous_builds_report(self):
        self.output.mkdir(parents=True)
        (self.output / "flutter-build.json").write_text('{"targets": [{"stale": true}]}')
        with mock.patch.dict(os.environ, COORDINATOR_NO_PROFILE="1"):
            result, receipt = self.run_build()
        self.assertEqual(result, 0)
        self.assertEqual(receipt["flutter_build"], dict(status="unavailable"))
        self.assertFalse((self.output / "flutter-build.json").exists())

    def test_profile_retains_timings_without_arbitrary_diagnostic_fields(self):
        path = self.desktop / "profile.json"
        target = dict(name="kernel_snapshot_program", elapsedMilliseconds=123, skipped=False, succeeded=True)
        path.write_text(json.dumps(dict(targets=[dict(target, argv="private-argument")], environment="private-env")))
        self.assertEqual(variants.flutter_timings(path), dict(status="recorded", targets=[target]))

    def test_missing_or_invalid_profiles_are_explicitly_unavailable(self):
        path = self.desktop / "profile.json"
        self.assertEqual(variants.flutter_timings(path), dict(status="unavailable"))
        valid = dict(name="kernel_snapshot_program", elapsedMilliseconds=123, skipped=False, succeeded=True)
        invalid = [None, {}, {"targets": []}, {"targets": [None]}, {"targets": [{"name": "incomplete"}]}]
        for field, value in (("name", "name\\nprivate=value"), ("elapsedMilliseconds", -1),
                             ("elapsedMilliseconds", True), ("skipped", "false"), ("succeeded", None)):
            invalid.append(dict(targets=[dict(valid, **{field: value})]))
        for value in invalid:
            with self.subTest(value=value):
                path.write_text(json.dumps(value))
                self.assertEqual(variants.flutter_timings(path), dict(status="unavailable"))

    def record(self, variant, name="Tim"):
        return json.loads((self.desktop / f"{variant}-{name}-publication.json").read_text())

    def test_publications_overlap_without_sharing_artifact_or_manifest_paths(self):
        result, receipt = self.run_build("--metadata-prefix", "harness/desktop/.ci/123")
        self.assertEqual(result, 0, receipt)
        intel, arm = self.record("intel"), self.record("apple-silicon")
        for field in intel:
            self.assertNotEqual(intel[field], arm[field], field)
        self.assertEqual(intel["GCS_PATH"], "harness/desktop/1.2.3/Tim-macos.zip")
        self.assertEqual(arm["GCS_PATH"], "harness/desktop/1.2.3/Tim-macos-arm64.zip")
        self.assertEqual((intel["OTA_KEY"], intel["DMG_KEY"]), ("tim-macos", "tim-macos-dmg"))
        self.assertEqual((arm["OTA_KEY"], arm["DMG_KEY"]), ("tim-macos-arm64", "tim-macos-arm64-dmg"))
        self.assertEqual(intel["METADATA_PATH"], "harness/desktop/.ci/123/macos-intel.json")
        self.assertEqual(arm["METADATA_PATH"], "harness/desktop/.ci/123/macos-apple-silicon.json")
        self.assertEqual(intel["APP_BUNDLE"], str(self.output / "intel/Harness.app"))
        self.assertEqual(intel["OUTPUT_DIR"], str(self.output / "intel/tim"))
        self.assertEqual((self.desktop / "compile-count").read_text(), "1")
        names = {item["name"] for item in receipt["checks"]}
        self.assertEqual({name for name in names if name.startswith(("package-", "publish-"))},
                         {"package-intel", "package-apple-silicon", "publish-intel", "publish-apple-silicon"})

    def test_the_bridge_flag_is_gone(self):
        with mock.patch.object(variants, "DESKTOP", self.desktop), contextlib.redirect_stderr(io.StringIO()), \
                self.assertRaises(SystemExit) as raised:
            variants.main(["1.2.3", "--metadata-prefix", "harness/desktop/.ci/123", "--bridge"])
        self.assertEqual(raised.exception.code, 2)
        self.assertFalse((self.desktop / "compile-count").exists())

    def test_internal_build_prefix_and_suffix_stay_off_product_paths(self):
        prefix = "harness/desktop-internal/" + "a" * 32
        result, receipt = self.run_build("--metadata-prefix", prefix, "--artifact-prefix", prefix, "--artifact-suffix=-1.2.3-abcd123")
        self.assertEqual(result, 0, receipt)
        for variant, filename in (("intel", "Tim-macos"), ("apple-silicon", "Tim-macos-arm64")):
            record = self.record(variant)
            self.assertEqual(record["GCS_PATH"], f"{prefix}/{filename}-1.2.3-abcd123.zip")
            self.assertEqual(record["DMG_GCS_PATH"], f"{prefix}/{filename}-1.2.3-abcd123.dmg")

    def test_failed_variant_blocks_success_but_preserves_both_results(self):
        with mock.patch.dict(os.environ, COORDINATOR_FAIL="intel"):
            result, receipt = self.run_build("--metadata-prefix", "harness/desktop/.ci/123")
        self.assertEqual(result, 1)
        results = {item["name"]: item for item in receipt["checks"]}
        self.assertEqual(results["publish-intel"]["status"], "failed")
        self.assertEqual(results["publish-apple-silicon"]["status"], "passed")
        self.assertEqual(receipt["status"], "failed")

    def test_a_variant_that_fails_to_package_uploads_neither(self):
        with mock.patch.dict(os.environ, COORDINATOR_FAIL="apple-silicon-package"):
            result, receipt = self.run_build("--metadata-prefix", "harness/desktop/.ci/123")
        self.assertEqual(result, 1)
        results = {item["name"]: item["status"] for item in receipt["checks"]}
        self.assertEqual(results["package-apple-silicon"], "failed")
        self.assertEqual(results["package-intel"], "passed")
        self.assertFalse([name for name in results if name.startswith("publish-")])
        self.assertFalse(list(self.desktop.glob("*-publication.json")))

    def test_failed_build_never_starts_publication(self):
        with mock.patch.dict(os.environ, COORDINATOR_FAIL="build"):
            result, receipt = self.run_build("--metadata-prefix", "harness/desktop/.ci/123")
        self.assertEqual(result, 1)
        self.assertEqual(len(receipt["checks"]), 1)
        self.assertFalse(list(self.desktop.glob("*-publication.json")))

    def test_each_part_does_its_own_and_no_other(self):
        prefix = ("--metadata-prefix", "harness/desktop/.ci/123")

        def names(receipt):
            return {item["name"].rsplit("-intel")[0] for item in receipt["checks"] if "apple-silicon" not in item["name"]}

        result, receipt = self.run_build("--only", "build")
        self.assertEqual((result, names(receipt)), (0, {"universal-build"}), receipt)
        self.assertFalse((self.output / "intel").exists())
        result, receipt = self.run_build("--only", "sign", *prefix)
        self.assertEqual((result, names(receipt)), (0, {"copy", "renderer", "package"}), receipt)
        self.assertEqual((self.desktop / "compile-count").read_text(), "1")
        self.assertFalse(list(self.desktop.glob("*-publication.json")))
        # The upload's runner has the packages alone.
        shutil.rmtree(self.desktop / "build/macos")
        result, receipt = self.run_build("--only", "upload", *prefix)
        self.assertEqual((result, names(receipt)), (0, {"publish"}), receipt)
        self.assertEqual(len(list(self.desktop.glob("*-publication.json"))), 2)

    def test_a_part_that_signs_or_uploads_refuses_what_only_a_build_takes(self):
        for part in ("sign", "upload"):
            for arguments in ([], ["--metadata-prefix", "scratch", "--dart-define=A=b"]):
                with self.subTest(part=part, arguments=arguments), contextlib.redirect_stderr(io.StringIO()), \
                        mock.patch.object(variants, "DESKTOP", self.desktop), self.assertRaises(SystemExit) as error:
                    variants.main(["1.2.3", "--only", part, *arguments])
                self.assertEqual(error.exception.code, 2)

    def test_invalid_versions_and_paths_fail_before_building(self):
        for arguments in (["../escape"], ["1.2.3", "--metadata-prefix", "../live"],
                          ["1.2.3", "--metadata-prefix", "/absolute"], ["1.2.3", "--artifact-prefix", "prefix"],
                          ["1.2.3", "--metadata-prefix", "scratch", "--artifact-suffix=../../escape"]):
            with self.subTest(arguments=arguments), mock.patch.object(variants, "DESKTOP", self.desktop):
                with self.assertRaises(SystemExit) as error:
                    variants.main(arguments)
                self.assertEqual(error.exception.code, 2)
        self.assertFalse((self.desktop / "compile-count").exists())


# What macOS knows every released Harness by (`codesign -d -r- /Applications/Tim.app`, 1.5.x).
REQUIREMENT = ('designated => anchor apple generic and identifier "ai.autonomous.harness" and '
               '(certificate leaf[field.1.2.840.113635.100.6.1.9] /* exists */ or '
               'certificate 1[field.1.2.840.113635.100.6.2.6] /* exists */ and '
               'certificate leaf[field.1.2.840.113635.100.6.1.13] /* exists */ and '
               'certificate leaf[subject.OU] = "54DJVWMJCC")')
TOOL = r'''
import json, os, plistlib, sys
from pathlib import Path
root, tool, args = Path(os.environ["SIGN_FIXTURE"]), Path(sys.argv[0]).name, sys.argv[1:]
mode = os.environ.get("SIGN_FAILURE", "")
if tool == "uname":
    print("Darwin")
elif tool == "plutil" and args[0] == "-extract":
    print({"CFBundleShortVersionString": "1.2.3", "CFBundleVersion": "10203"}[args[1]])
elif tool == "plutil":
    assert args[:3] == ["-convert", "xml1", "-o"], args
    data = plistlib.dumps(plistlib.loads(sys.stdin.buffer.read() if args[4] == "-" else Path(args[4]).read_bytes()))
    sys.stdout.buffer.write(data) if args[3] == "-" else Path(args[3]).write_bytes(data)
elif tool == "lipo":
    # Xcode 27.3's refuses two architectures at once.
    assert len(args) == 3 and args[1] == "-verify_arch", args
    sys.exit(args[2] == "x86_64" and mode == "thin")
elif tool == "flutter":
    settings = {key: value for key, value in os.environ.items() if key.startswith("FLUTTER_XCODE_")}
    (root / "flutter.json").write_text(json.dumps(settings))
    (root / "desktop/build/macos/Build/Products/Release/Harness.app/Contents/Frameworks").mkdir(parents=True)
elif tool == "codesign" and "--sign" in args:
    signed = dict(args=args)
    if "--entitlements" in args:
        signed["entitlements"] = Path(args[args.index("--entitlements") + 1]).read_text()
        (root / "entitlements").write_text(signed["entitlements"])
    with (root / "signed").open("a") as log:
        log.write(json.dumps(signed) + "\n")
elif tool == "codesign" and "--entitlements" in args:
    other = plistlib.dumps({"com.apple.security.get-task-allow": True}).decode()
    print(other if mode == "entitlements" else (root / "entitlements").read_text(), end="")
elif tool == "codesign" and "-r-" in args:
    print("designated => identifier another" if mode == "requirement" else os.environ["SIGN_REQUIREMENT"])
elif tool == "codesign" and "--verify" in args:
    # Another certificate's signature is whole: only the requirement given with -R refuses it.
    asked = "-R=" + os.environ["SIGN_REQUIREMENT"].removeprefix("designated => ") in args
    sys.exit(3 if mode == "certificate" and asked else mode == "verify")
elif tool == "codesign":
    print("CodeDirectory flags=" + ("0x0(none)" if mode == "runtime" else "0x10000(runtime)"), file=sys.stderr)
'''


class MacOSSigningTests(unittest.TestCase):
    """publish-macos-variant.sh is the one place a macOS release is signed."""

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        for name in ("desktop/scripts/publish-macos-variant.sh", "desktop/macos/Runner/Release.entitlements"):
            (self.root / name).parent.mkdir(parents=True)
            shutil.copy(ROOT / name, self.root / name)
        (self.root / "bin").mkdir()
        for tool in ("uname", "plutil", "lipo", "codesign", "flutter"):
            (self.root / "bin" / tool).write_text(f"#!{sys.executable} -I\n{TOOL}")
            (self.root / "bin" / tool).chmod(0o755)

    def run_script(self, variant, *options, failure=""):
        app = self.root / variant / "Harness.app"
        for name in ("App.framework", "FlutterMacOS.framework"):
            (app / "Contents/Frameworks" / name).mkdir(parents=True, exist_ok=True)
        (app / "Contents/Info.plist").write_bytes(plistlib.dumps({"CFBundleIdentifier": "ai.autonomous.harness"}))
        (self.root / "signed").write_text("")
        environment = dict(os.environ, PATH=f"{self.root / 'bin'}{os.pathsep}{os.environ['PATH']}", SIGN_IDENTITY="Our name",
                           SIGN_FIXTURE=str(self.root), SIGN_FAILURE=failure, SIGN_REQUIREMENT=REQUIREMENT)
        environment.pop("APP_BUNDLE", None)
        if "--no-build" in options:
            environment["APP_BUNDLE"] = str(app)
            # sign-macos has no Flutter: signing must not ask for it.
            (self.root / "bin/flutter").unlink(missing_ok=True)
            environment["PATH"] = os.pathsep.join(folder for folder in environment["PATH"].split(os.pathsep)
                                                  if not Path(folder, "flutter").exists())
        done = subprocess.run(["bash", str(self.root / "desktop/scripts/publish-macos-variant.sh"), variant, "1.2.3", *options],
                              env=environment, capture_output=True, text=True, timeout=30)
        return app, done, [json.loads(line) for line in (self.root / "signed").read_text().splitlines()]

    def test_the_frameworks_are_signed_before_the_app_that_seals_them(self):
        # The Intel build's renderer is pinned with macOS's own PlistBuddy.
        for variant in ("apple-silicon", *(("intel",) if sys.platform == "darwin" else ())):
            with self.subTest(variant=variant):
                app, done, signed = self.run_script(variant, "--no-build", "--build-only")
                self.assertEqual(done.returncode, 0, done.stderr)
                self.assertEqual([item["args"][-1] for item in signed],
                                 [str(app / "Contents/Frameworks/App.framework"),
                                  str(app / "Contents/Frameworks/FlutterMacOS.framework"), str(app)])
                for item in signed:
                    self.assertEqual(item["args"][:4], ["--force", "--sign", "Our name", "--timestamp"])
                for item in signed[:2]:
                    self.assertEqual(len(item["args"]), 5, "a framework carries no runtime flag and no entitlements")
                self.assertEqual(signed[2]["args"][4:7], ["--options", "runtime", "--entitlements"])
                self.assertIn(f"-r={REQUIREMENT}", signed[2]["args"])
                self.assertEqual(plistlib.loads(signed[2]["entitlements"].encode()), {
                    "com.apple.security.network.client": True, "com.apple.security.network.server": True,
                    "com.apple.security.get-task-allow": False})
                self.assertNotIn("<!--", signed[2]["entitlements"])

    def test_a_signature_that_came_out_different_stops_it(self):
        for failure, why in (("entitlements", "the app was not signed with Release.entitlements"),
                             ("requirement", "the app's designated requirement changed"),
                             ("verify", "the signature does not verify"),
                             ("certificate", "the signature does not verify"), ("runtime", "hardened runtime missing")):
            with self.subTest(failure=failure):
                _, done, _ = self.run_script("apple-silicon", "--no-build", "--build-only", failure=failure)
                self.assertEqual(done.returncode, 1, done.stdout)
                self.assertIn(why, done.stderr)

    def test_an_app_without_both_architectures_is_not_signed(self):
        _, done, signed = self.run_script("apple-silicon", "--no-build", "--build-only", failure="thin")
        self.assertEqual((done.returncode, signed), (1, []))
        self.assertIn("not a universal macOS binary", done.stderr)

    def test_xcode_signs_nothing_and_an_unsigned_build_is_left_so(self):
        _, done, signed = self.run_script("apple-silicon", "--unsigned")
        self.assertEqual((done.returncode, signed), (0, []), done.stderr)
        self.assertEqual(json.loads((self.root / "flutter.json").read_text()),
                         {"FLUTTER_XCODE_CODE_SIGNING_ALLOWED": "NO", "FLUTTER_XCODE_CODE_SIGNING_REQUIRED": "NO"})
        _, done, _ = self.run_script("apple-silicon", "--unsigned", "--no-build")
        self.assertEqual(done.returncode, 1)


if __name__ == "__main__":
    unittest.main()

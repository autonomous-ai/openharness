"""Exercise the real uploader with disposable signing/storage tool processes."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
UPLOADER = ROOT / "desktop/scripts/upload-desktop.sh"

TOOL = r'''
import json, os, shutil, sys, time
from pathlib import Path
root = Path(os.environ["UPLOAD_FIXTURE"])
tool = Path(sys.argv[0]).name
args = sys.argv[1:]
mode = os.environ.get("UPLOAD_FAILURE", "")
notarize = os.environ.get("UPLOAD_NOTARIZE", "1") == "1"
with (root / "tools.log").open("a") as log:
    log.write(" ".join([tool, *args[:2]]) + "\n")
def mark(name):
    (root / name).touch()
def wait_for(name):
    end = time.monotonic() + 4
    while not (root / name).exists():
        if time.monotonic() >= end:
            raise RuntimeError("did not overlap: waiting for " + name)
        time.sleep(.01)
if tool == "curl":
    print('{}')
elif tool == "plutil":
    print('1.2.3')
elif tool == "ditto":
    source, target = map(Path, args[-2:])
    if "-c" not in args and target.parent == Path(os.environ["OUTPUT_DIR"]):
        # The shape's own copy of the build, made before anything is signed, notarized or stapled.
        assert not (source / 'ticket').exists()
        shutil.copytree(source, target)
        mark('shaped-' + target.name)
    elif "-c" not in args:
        if notarize:
            assert (source / 'ticket').exists()
            assert (root / 'app-approved').exists()
        shutil.copytree(source, target)
        (root / 'stage-path').write_text(str(target.parent))
    elif "--zlibCompressionLevel" in args:
        assert not (source / 'ticket').exists()
        target.write_text('unstapled submission')
    else:
        if notarize:
            assert (source / 'ticket').exists()
            assert (root / 'app-approved').exists()
        mark('zip-started')
        (root / 'zipped').write_text(source.name)
        if notarize:
            wait_for('dmg-terminal')
        mark('zip-finished')
        if mode == 'zip':
            sys.exit(9)
        rebuilt = ' (rebuilt)' if os.environ.get('UPLOAD_REBUILT') else ''
        target.write_text(('stapled final zip' if notarize else 'signed zip') + rebuilt)
elif tool == "hdiutil":
    stage = Path(args[args.index('-srcfolder') + 1])
    if notarize:
        assert (stage / (os.environ.get('APP_NAME', 'Tim') + '.app') / 'ticket').exists()
    assert '-quiet' not in args, 'hdiutil -quiet closes its own error output'
    image = Path(args[-1])
    calls = root / 'hdiutil-calls'
    calls.write_text(calls.read_text() + 'x' if calls.exists() else 'x')
    assert not image.exists(), 'the image a failed try left was not removed'
    if mode == 'dmg-create' or (mode == 'dmg-create-once' and len(calls.read_text()) == 1):
        image.write_text('half an image')
        print('hdiutil: create failed - Resource busy', file=sys.stderr)
        sys.exit(8)
    image.write_text('stapled app in dmg' if notarize else 'signed app in dmg')
elif tool == "sleep":
    pass
elif tool == "xcrun":
    if args[:2] == ['notarytool', 'submit']:
        dmg = args[2].endswith('.dmg')
        if dmg:
            wait_for('zip-started')
            mark('dmg-notary-started')
            if mode in ('dmg-notary', 'dmg-tool'):
                mark('dmg-terminal')
            if mode == 'dmg-tool':
                sys.exit(7)
        invalid = mode == ('dmg-notary' if dmg else 'app-notary')
        print(json.dumps({'id': 'fixture', 'status': 'Invalid' if invalid else 'Accepted'}))
    elif args[:2] == ['stapler', 'staple']:
        target = Path(args[2])
        if target.is_dir():
            (target / 'ticket').touch()
        else:
            target.write_text(target.read_text() + ' and dmg ticket')
elif tool == "spctl":
    if args[-1].endswith('.dmg'):
        mark('dmg-terminal')
        if mode == 'dmg-gatekeeper':
            sys.exit(6)
        mark('dmg-approved')
    else:
        if mode == 'app-gatekeeper':
            sys.exit(6)
        mark('app-approved')
elif tool == "gcloud":
    # A bucket in uploads/, by file name, each object's generation beside it (<name>.gen; 1 when written by hand).
    uploads = root / 'uploads'
    def stored(uri):
        return uploads / uri.split('#')[0].rsplit('/', 1)[-1]
    def generation(uri):
        gen = stored(uri).with_name(stored(uri).name + '.gen')
        return int(gen.read_text()) if gen.exists() else 1 if stored(uri).exists() else 0
    if args == ['storage', '--help']:
        sys.exit(0)
    if args[:2] == ['storage', 'ls']:
        # A read of the manifest that fails for another reason than "not there" (#5406).
        if mode == 'manifest-read' and args[2].endswith('metadata.json'):
            print('ERROR: (gcloud.storage.ls) HTTPError 403: caller does not have storage.objects.list access.',
                  file=sys.stderr)
            sys.exit(1)
        if not stored(args[2]).exists():
            print(f'ERROR: (gcloud.storage.ls) One or more URLs matched no objects: {args[2]}', file=sys.stderr)
            sys.exit(1)
        print(args[2])
        sys.exit(0)
    if args[:3] == ['storage', 'objects', 'describe']:
        # A read of the manifest that fails for another reason than "not there" (#5406).
        if mode == 'manifest-read' and args[3].endswith('metadata.json'):
            print('ERROR: (gcloud.storage.objects.describe) HTTPError 403: caller does not have storage.objects.get access.',
                  file=sys.stderr)
            sys.exit(1)
        if not stored(args[3]).exists():
            print(f'ERROR: (gcloud.storage.objects.describe) {args[3]} not found: 404.', file=sys.stderr)
            sys.exit(1)
        if '--format=value(generation)' in args:
            print(generation(args[3]))
        else:
            print(json.dumps({'generation': str(generation(args[3])), 'size': stored(args[3]).stat().st_size}))
    elif args[:2] == ['storage', 'cat']:
        assert args[2].endswith('#1'), args
        sys.stdout.buffer.write(stored(args[2]).read_bytes())
    elif args[:2] == ['storage', 'cp']:
        source, target = [arg for arg in args[2:] if not arg.startswith('--')]
        if source.startswith('gs://'):
            if not stored(source).exists():
                sys.exit(1)
            shutil.copyfile(stored(source), target)
            sys.exit(0)
        assert (root / 'zip-finished').exists(), 'uploaded before compression finished'
        if notarize:
            assert (root / 'dmg-approved').exists(), 'uploaded before DMG verification'
        # Another publisher writes the manifest just before this one's first write lands (#5421): a key of Tim's, or
        # (manifest-race-old) an old key, which makes the manifest one from before the bridge.
        if mode in ('manifest-race', 'manifest-race-old') and target.endswith('metadata.json') and not (root / 'raced').exists():
            (root / 'raced').touch()
            other = json.loads(stored(target).read_text()) if stored(target).exists() else {}
            other['desktop-linux-x64' if mode == 'manifest-race-old' else 'tim-linux-x64'] = {'version': '1.2.3'}
            uploads.mkdir(exist_ok=True)
            after = generation(target) + 1
            stored(target).write_text(json.dumps(other))
            stored(target).with_name(stored(target).name + '.gen').write_text(str(after))
        match = [arg.split('=', 1)[1] for arg in args if arg.startswith('--if-generation-match=')]
        if match and int(match[0]) != generation(target):
            print('HTTPError 412: At least one of the pre-conditions you specified did not hold.', file=sys.stderr)
            sys.exit(1)
        uploads.mkdir(exist_ok=True)
        after = generation(target) + 1
        shutil.copyfile(source, stored(target))
        stored(target).with_name(stored(target).name + '.gen').write_text(str(after))
    else:
        raise AssertionError('unexpected gcloud call: ' + repr(args))
elif tool not in ('flutter', 'codesign'):
    raise AssertionError('unexpected tool: ' + tool)
'''


class MacOSUploadTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name) / "fixture with spaces"
        self.root.mkdir()
        self.bin = self.root / "bin"
        self.bin.mkdir()
        for name in ("curl", "plutil", "ditto", "hdiutil", "xcrun", "spctl", "gcloud", "flutter", "codesign", "sleep"):
            path = self.bin / name
            path.write_text(f"#!{sys.executable} -I\n" + TOOL)
            path.chmod(0o755)
        self.app = self.root / "Harness.app"
        self.app.mkdir()
        self.output = self.root / "output"
        self.env = dict(os.environ, PATH=str(self.bin) + os.pathsep + os.environ["PATH"],
                        APP_BUNDLE=str(self.app), OUTPUT_DIR=str(self.output),
                        UPLOAD_FIXTURE=str(self.root), GCS_BUCKET="fixture-bucket",
                        GCS_PATH="fixture/Harness.zip", DMG_GCS_PATH="fixture/Harness.dmg",
                        METADATA_PATH="fixture/metadata.json")

    def upload(self, failure="", notarize=True, options=(), **env):
        options = [*options] + ([] if notarize else ["--no-notarize"])
        result = subprocess.run(["bash", str(UPLOADER), "--no-build", "1.2.3", *options],
                                env=dict(self.env, UPLOAD_FAILURE=failure, UPLOAD_NOTARIZE=str(int(notarize)), **env),
                                text=True, capture_output=True, timeout=12)
        stage = self.root / "stage-path"
        if stage.exists():
            self.assertFalse(Path(stage.read_text()).exists(), "DMG staging directory leaked")
        return result

    def test_compression_and_dmg_notarization_overlap_but_upload_waits_for_both(self):
        result = self.upload()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertTrue((self.root / "dmg-notary-started").exists())
        uploads = self.root / "uploads"
        self.assertEqual((uploads / "Harness.zip").read_text(), "stapled final zip")
        self.assertEqual((uploads / "Harness.dmg").read_text(), "stapled app in dmg and dmg ticket")
        self.assertEqual(set(json.loads((uploads / "metadata.json").read_text())),
                         {"tim-macos", "tim-macos-dmg"})
        self.assertIn("packaging timing: final-zip ", result.stderr)
        self.assertIn("packaging timing: dmg-notarization ", result.stderr)

    def test_packages_tims_shape_from_a_copy_and_never_staples_the_build(self):
        result = self.upload()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        # The zip's top level is Tim.app, what Tim's updater unpacks; the build itself stays as Xcode made it.
        self.assertEqual((self.root / "zipped").read_text(), "Tim.app")
        self.assertTrue((self.output / "Tim.app/ticket").exists())
        self.assertFalse((self.app / "ticket").exists())
        self.assertTrue((self.output / "Tim-macos-1.2.3.zip").exists())

    # The bridge's own part (build-macos-variants.py --bridge), which publish-desktop-manifest.py --bridge publishes.
    PART = "fixture/.ci/7-1/harness-macos-apple-silicon.json"

    def test_the_bridge_packages_harness_shape_on_the_old_keys(self):
        result = self.upload(APP_NAME="Harness", OTA_KEY="desktop-macos-arm64", DMG_KEY="desktop-macos-arm64-dmg",
                             METADATA_PATH=self.PART)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual((self.root / "zipped").read_text(), "Harness.app")
        self.assertTrue((self.output / "Harness-macos-1.2.3.dmg").exists())
        self.assertEqual(set(json.loads((self.root / "uploads/harness-macos-apple-silicon.json").read_text())),
                         {"desktop-macos-arm64", "desktop-macos-arm64-dmg"})

    def live(self, keys, name="metadata.json"):
        uploads = self.root / "uploads"
        uploads.mkdir(exist_ok=True)
        manifest = {key: {"version": "1.2.2"} for key in keys}
        (uploads / name).write_text(json.dumps(manifest))
        return manifest

    # Before the bridge, a Harness-shaped package on the live desktop-macos keys would move every Mac onto a build no
    # update pair vouched for, and strand it on tim-macos: only publish-desktop-manifest.py --bridge writes those keys.
    def test_harness_shape_goes_only_into_the_bridges_own_part(self):
        old = dict(APP_NAME="Harness", OTA_KEY="desktop-macos", DMG_KEY="desktop-macos-dmg")
        before = self.live(["desktop-macos", "desktop-linux-x64"])
        for path in ("fixture/metadata.json", "harness/desktop/metadata.json", "fixture/harness-macos-intel.json.bak"):
            with self.subTest(path=path):
                result = self.upload(METADATA_PATH=path, **old)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("Harness.app goes only into the bridge's own part", result.stderr)
                self.assertIn("nothing was packaged", result.stderr)
                self.assertEqual(json.loads((self.root / "uploads/metadata.json").read_text()), before)
        # Its part's path, holding other keys than its own: refused at the manifest, before anything uploads.
        part = self.live(["desktop-macos", "desktop-linux-x64"], "harness-macos-intel.json")
        result = self.upload(METADATA_PATH="fixture/.ci/7-1/harness-macos-intel.json", **old)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("only publish-desktop-manifest.py --bridge writes the desktop-* keys", result.stderr)
        self.assertIn("nothing was uploaded", result.stderr)
        self.assertEqual(json.loads((self.root / "uploads/harness-macos-intel.json").read_text()), part)

    # publish-desktop-manifest.py's shape rule, on the path that writes a manifest itself (make upload-desktop): Tim's
    # keys appear first in the bridge, beside the old ones, and the old ones never move after it.
    def test_tims_keys_are_refused_on_a_manifest_the_bridge_has_not_reached_and_nothing_uploads(self):
        before = self.live(["desktop-macos", "desktop-linux-x64"])
        result = self.upload()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("the first tim-* keys come from the bridge release", result.stderr)
        self.assertIn("nothing was uploaded", result.stderr)
        self.assertEqual(sorted(path.name for path in (self.root / "uploads").iterdir()), ["metadata.json"])
        self.assertEqual(json.loads((self.root / "uploads/metadata.json").read_text()), before)

    def test_the_old_keys_are_refused_once_tims_are_live(self):
        before = self.live(["tim-macos"], "harness-macos-intel.json")
        result = self.upload(APP_NAME="Harness", OTA_KEY="desktop-macos", DMG_KEY="desktop-macos-dmg",
                             METADATA_PATH="fixture/.ci/7-1/harness-macos-intel.json")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("after the bridge they stay frozen", result.stderr)
        self.assertEqual(json.loads((self.root / "uploads/harness-macos-intel.json").read_text()), before)

    def test_tims_keys_go_on_a_manifest_after_the_bridge(self):
        self.live(["desktop-macos", "tim-macos"])
        result = self.upload()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        manifest = json.loads((self.root / "uploads/metadata.json").read_text())
        self.assertEqual(manifest["tim-macos"]["version"], "1.2.3")
        self.assertEqual(manifest["desktop-macos"], {"version": "1.2.2"})

    def test_a_shape_on_the_other_shapes_keys_is_refused_before_packaging(self):
        # An old install takes whatever its key names and can only use Harness.app; Tim's updater only Tim.app.
        for env in (dict(APP_NAME="Tim", OTA_KEY="desktop-macos", DMG_KEY="desktop-macos-dmg"),
                    dict(APP_NAME="Harness"),
                    dict(APP_NAME="Tim", DMG_KEY="desktop-macos-dmg"),
                    dict(APP_NAME="Harness", OTA_KEY="desktop-macos", DMG_KEY="tim-macos-dmg"),
                    dict(APP_NAME="Other", OTA_KEY="other-macos", DMG_KEY="other-macos-dmg")):
            with self.subTest(env=env):
                result = self.upload(**env)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("nothing was packaged", result.stderr)
                self.assertFalse((self.root / "tools.log").exists() and "ditto" in (self.root / "tools.log").read_text())
                self.assertFalse((self.root / "uploads").exists())

    def test_failed_zip_prevents_all_uploads(self):
        result = self.upload("zip")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("final ZIP compression failed", result.stderr)
        self.assertFalse((self.root / "uploads").exists())

    def test_dmg_failures_reap_the_compressor_before_returning(self):
        for failure in ("dmg-notary", "dmg-tool", "dmg-gatekeeper"):
            with self.subTest(failure=failure):
                # Each failure runs in its own disposable fixture.
                case = MacOSUploadTests()
                case.setUp()
                try:
                    result = case.upload(failure)
                    self.assertNotEqual(result.returncode, 0)
                    self.assertTrue((case.root / "zip-finished").exists())
                    self.assertFalse((case.root / "uploads").exists())
                finally:
                    case.doCleanups()

    def test_app_rejections_stop_before_final_artifacts(self):
        for failure in ("app-notary", "app-gatekeeper", "dmg-create"):
            with self.subTest(failure=failure):
                case = MacOSUploadTests()
                case.setUp()
                try:
                    result = case.upload(failure)
                    self.assertNotEqual(result.returncode, 0)
                    self.assertFalse((case.root / "zip-started").exists())
                    self.assertFalse((case.root / "uploads").exists())
                finally:
                    case.doCleanups()

    def tools(self):
        return (self.root / "tools.log").read_text().splitlines()

    def test_dmg_create_shows_hdiutils_error_and_retries_without_signing_or_notarizing_again(self):
        result = self.upload("dmg-create-once")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual((self.root / "hdiutil-calls").read_text(), "xx")
        self.assertIn(">> dmg-create: try 1 of 3 failed (status 8)", result.stderr)
        self.assertIn("hdiutil: create failed - Resource busy", result.stderr)
        self.assertIn(">> dmg-create: try 2 of 3 passed", result.stderr)
        tools = self.tools()
        self.assertEqual(sum(line.startswith("codesign") for line in tools), 1)
        self.assertEqual(sum(line == "xcrun notarytool submit" for line in tools), 2)
        self.assertEqual((self.root / "uploads/Harness.dmg").read_text(), "stapled app in dmg and dmg ticket")

    def test_dmg_create_gives_up_after_three_tries_with_each_status_and_error(self):
        result = self.upload("dmg-create")
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual((self.root / "hdiutil-calls").read_text(), "xxx")
        for attempt in (1, 2, 3):
            self.assertIn(f">> dmg-create: try {attempt} of 3 failed (status 8)", result.stderr)
        self.assertEqual(result.stderr.count("hdiutil: create failed - Resource busy"), 3)
        self.assertIn("packaging timing: dmg-create ", result.stderr)
        self.assertFalse(any(line.startswith("codesign") for line in self.tools()))
        self.assertFalse((self.root / "uploads").exists())

    def test_a_rerun_with_the_same_bytes_skips_each_upload_and_still_writes_the_manifest(self):
        self.assertEqual(self.upload().returncode, 0)
        # The same build again: its shape's copy is made afresh, so the stapled one of the first run is not reused.
        result = self.upload()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        for path in ("fixture/Harness.zip", "fixture/Harness.dmg"):
            self.assertIn(f">> already uploaded: gs://fixture-bucket/{path} (sha256=", result.stdout)
        self.assertEqual((self.root / "uploads/Harness.zip").read_text(), "stapled final zip")
        self.assertEqual(set(json.loads((self.root / "uploads/metadata.json").read_text())),
                         {"tim-macos", "tim-macos-dmg"})

    def test_a_rerun_with_rebuilt_bytes_fails_naming_the_path_and_overwrites_nothing(self):
        self.assertEqual(self.upload().returncode, 0)
        result = self.upload(UPLOAD_REBUILT="1")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("error: gs://fixture-bucket/fixture/Harness.zip already holds different bytes", result.stderr)
        self.assertEqual((self.root / "uploads/Harness.zip").read_text(), "stapled final zip")

    # A manifest read that fails for another reason than "not there" stops the run: it never merges from an empty
    # manifest, which would drop every other key (#5406).
    def test_a_manifest_read_that_fails_otherwise_stops_and_writes_no_manifest(self):
        result = self.upload("manifest-read")
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn("cannot read gs://fixture-bucket/fixture/metadata.json's generation", result.stderr)
        self.assertIn("HTTPError 403", result.stderr)
        self.assertFalse((self.root / "uploads/metadata.json").exists())

    def test_a_manifest_that_is_not_there_starts_one_and_one_that_does_not_parse_stops(self):
        result = self.upload()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("into gs://fixture-bucket/fixture/metadata.json (over generation 0)", result.stdout)
        # The same build again: its shape's copy is made afresh, so the build itself was never stapled.
        (self.root / "uploads/metadata.json").write_text('{"cli": {"version": "0.7.47"}')
        result = self.upload()
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn("fixture/metadata.json#1 is not a JSON object", result.stderr)
        self.assertEqual((self.root / "uploads/metadata.json").read_text(), '{"cli": {"version": "0.7.47"}')

    # Another publisher writing the manifest between this upload's read and its write is read again and kept: the write
    # is generation-checked, never a plain overwrite that drops their key (#5421).
    def test_another_publisher_writing_the_manifest_meanwhile_keeps_its_key(self):
        result = self.upload("manifest-race")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("fixture/metadata.json changed since it was read (generation 0): reading it again, try 2 of 3",
                      result.stdout)
        self.assertEqual(set(json.loads((self.root / "uploads/metadata.json").read_text())),
                         {"tim-linux-x64", "tim-macos", "tim-macos-dmg"})

    # The shape rule holds on the manifest as read at the write, a race's re-read too: an old key landing meanwhile
    # makes it a manifest from before the bridge, which no tim-* key may reach but the bridge's own publish.
    def test_a_race_that_makes_the_manifest_one_from_before_the_bridge_stops_the_write(self):
        result = self.upload("manifest-race-old")
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn("reading it again, try 2 of 3", result.stdout)
        self.assertIn("the first tim-* keys come from the bridge release", result.stderr)
        self.assertEqual(json.loads((self.root / "uploads/metadata.json").read_text()),
                         {"desktop-linux-x64": {"version": "1.2.3"}})

    # The one read of the manifest before any upload (gcs_manifest.py --check, #5434): one that does not read as a JSON
    # object stops the upload before the ZIP and the DMG go up.
    def test_a_manifest_that_does_not_parse_stops_before_any_upload(self):
        (self.root / "uploads").mkdir()
        (self.root / "uploads/metadata.json").write_text('{"cli": ')
        result = self.upload()
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn("fixture/metadata.json#1 is not a JSON object", result.stderr)
        self.assertEqual(sorted(path.name for path in (self.root / "uploads").iterdir()), ["metadata.json"])

    def test_package_first_then_upload_what_was_packaged_without_packaging_again(self):
        result = self.upload(options=["--no-upload"])
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertFalse((self.root / "uploads").exists())
        self.assertFalse(any(line.startswith("gcloud") for line in self.tools()))
        self.assertTrue((self.output / "Tim-macos-1.2.3.zip").exists())
        (self.root / "tools.log").unlink()
        result = self.upload(options=["--upload-packaged"])
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual((self.root / "uploads/Harness.zip").read_text(), "stapled final zip")
        self.assertEqual((self.root / "uploads/Harness.dmg").read_text(), "stapled app in dmg and dmg ticket")
        self.assertEqual({line.split()[0] for line in self.tools()}, {"gcloud", "curl"})

    def test_upload_packaged_refuses_files_not_packaged_or_changed_since(self):
        result = self.upload(options=["--upload-packaged"])
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("nothing was uploaded", result.stderr)
        self.assertEqual(self.upload(options=["--no-upload"]).returncode, 0)
        for name in ("Tim-macos-1.2.3.zip", "Tim-macos-1.2.3.dmg"):
            with self.subTest(name=name):
                packaged = (self.output / name).read_bytes()
                (self.output / name).write_text("swapped after packaging")
                result = self.upload(options=["--upload-packaged"])
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(f"{name} changed since it was packaged", result.stderr)
                self.assertFalse((self.root / "uploads").exists())
                (self.output / name).write_bytes(packaged)

    def test_upload_packaged_refuses_a_package_notarized_otherwise(self):
        self.assertEqual(self.upload(notarize=False, options=["--no-upload"]).returncode, 0)
        result = self.upload(options=["--upload-packaged"])
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("was packaged without notarization", result.stderr)
        self.assertFalse((self.root / "uploads").exists())

    def test_a_packaging_run_that_fails_early_leaves_no_earlier_package_to_upload(self):
        self.assertEqual(self.upload(options=["--no-upload"]).returncode, 0)
        # The bundle is gone: packaging stops before it reaches the files the earlier run left.
        failed = self.upload(options=["--no-upload"], APP_BUNDLE=str(self.root / "missing.app"))
        self.assertNotEqual(failed.returncode, 0)
        result = self.upload(options=["--upload-packaged"])
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("was not packaged", result.stderr)
        self.assertFalse((self.root / "uploads").exists())

    def test_upload_modes_refuse_each_other_and_a_build(self):
        result = self.upload(options=["--no-upload", "--upload-packaged"])
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("--no-upload and --upload-packaged contradict each other", result.stderr)
        result = subprocess.run(["bash", str(UPLOADER), "1.2.3", "--upload-packaged"], env=self.env,
                                text=True, capture_output=True, timeout=12)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("--upload-packaged requires --no-build", result.stderr)

    def test_explicit_no_notarize_keeps_its_existing_artifacts(self):
        result = self.upload(notarize=False)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertFalse((self.root / "dmg-notary-started").exists())
        self.assertEqual((self.root / "uploads/Harness.zip").read_text(), "signed zip")


if __name__ == "__main__":
    unittest.main()

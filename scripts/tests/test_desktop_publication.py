"""Execute the real publisher/upload commands against a disposable object store."""
import hashlib
import importlib.util
import json
import re
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

spec = importlib.util.spec_from_file_location("desktop_publication_fixture",
                                              Path(__file__).resolve().parents[1] / "desktop_publication_fixture.py")
fixture = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fixture)
ROOT, FixtureSigner, artifact_upload_script, make_parts = (
    fixture.ROOT, fixture.FixtureSigner, fixture.artifact_upload_script, fixture.make_parts)

URI = "gs://fixture-bucket/harness/desktop/metadata.json"
ADDRESS = "https://fixture.invalid/1.2.2"
NAMES = {
    "tim-macos": "Tim-macos.zip", "tim-macos-dmg": "Tim-macos.dmg", "tim-macos-arm64": "Tim-macos-arm64.zip",
    "tim-macos-arm64-dmg": "Tim-macos-arm64.dmg", "tim-linux-x64": "Tim-linux-x64.AppImage",
    "tim-linux-arm64": "Tim-linux-arm64.AppImage", "tim-windows-x64": "Tim-windows-x64.zip",
    "tim-windows-arm64": "Tim-windows-arm64.zip", "tim-windows-installer": "Tim-install.exe",
}
GCLOUD = f"#!{sys.executable} -I\n" + r'''import json, os, sys
from pathlib import Path
path = Path(os.environ['FAKE_CLOUD_STATE'])
state = json.loads(path.read_text())
args = sys.argv[1:]
state.setdefault('calls', []).append(args)
objects = state['objects']
def save(): path.write_text(json.dumps(state))
def fail(message):
    save()
    print(message, file=sys.stderr)
    sys.exit(1)
if args[:3] == ['storage', 'objects', 'describe']:
    if os.environ.get('FAKE_READ_ERROR'): fail(os.environ['FAKE_READ_ERROR'])
    obj = objects.get(args[3])
    if obj is None: fail(f'ERROR: (gcloud.storage.objects.describe) {args[3]} not found: 404.')
    if '--format=value(generation)' in args: print(obj['generation'])
    else: print(json.dumps({'generation': str(obj['generation']), 'size': len(obj['data'].encode())}))
elif args[:2] == ['storage', 'cat']:
    # gcs_put_once.py's read of an artifact that is already there, pinned at its generation.
    uri, generation = args[2].rsplit('#', 1)
    obj = objects[uri]
    if int(generation) != obj['generation']: fail('HTTPError 404: old generation gone')
    sys.stdout.write(obj['data'])
elif args[:2] == ['storage', 'cp'] and args[2].startswith('gs://'):
    # A read pinned at a generation, as gcs_manifest.py reads (#5434): another writer landing first makes it miss.
    uri, generation = args[2].rsplit('#', 1)
    obj = objects[uri]
    if os.environ.get('FAKE_READ_RACE'):
        obj['generation'] += 1
        obj['data'] = '{"external": "preserved"}'
    if int(generation) != obj['generation']: fail(f'ERROR: (gcloud.storage.cp) The following URLs matched no objects or files: {args[2]}')
    Path(args[3]).write_text(obj['data'])
elif args[:2] == ['storage', 'cp']:
    source, target = [a for a in args[2:] if not a.startswith('--')]
    obj = objects.get(target)
    # Another writer lands just before this write, once: a pinned write must fail closed, never read and merge again.
    if os.environ.get('FAKE_WRITE_RACE') and target.endswith('/metadata.json') and not state.get('raced'):
        state['raced'] = True
        obj['generation'] += 1
        obj['data'] = '{"external": "preserved"}'
    expected = next((a.split('=', 1)[1] for a in args if a.startswith('--if-generation-match=')), None)
    actual = obj['generation'] if obj else 0
    if expected is not None and int(expected) != actual: fail('HTTPError 412: generation mismatch')
    objects[target] = {'generation': actual + 1, 'data': Path(source).read_text()}
else:
    fail('unexpected gcloud arguments: ' + repr(args))
save()
'''


class DesktopPublicationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        folder = tempfile.TemporaryDirectory()
        cls.addClassCleanup(folder.cleanup)
        cls.signer = FixtureSigner(folder.name)

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.parts = self.root / "parts"
        self.entries = make_parts(self.parts, "1.2.2", ADDRESS, self.signer)
        bindir = self.root / "bin"
        bindir.mkdir()
        client = bindir / "gcloud"
        client.write_text(GCLOUD)
        client.chmod(0o755)
        self.state_path = self.root / "cloud.json"
        self.env = dict(os.environ, PATH=f"{bindir}:{os.environ['PATH']}", FAKE_CLOUD_STATE=str(self.state_path))
        self.seed()

    def seed(self, version="1.2.1"):
        live = {key: dict(entry, version=version) for key, entry in self.entries.items()}
        live["other-product"] = {"keep": True}
        self.state_path.write_text(json.dumps(dict(objects={URI: dict(generation=7, data=json.dumps(live))})))

    def state(self):
        return json.loads(self.state_path.read_text())

    def recorded(self, **change):
        """What the jobs recorded: each part's own sum, a dot after each character, but for change's names."""
        entries = {}
        for path in self.parts.glob("*.json"):
            entries.update(json.loads(path.read_text()))
        sums = {name: "".join(f"{character}." for character in entries[key]["sha256"])
                for key, name in NAMES.items() if key in entries}
        return " ".join(f"{name}={sum}" for name, sum in {**sums, **change}.items() if sum is not None)

    def run_publisher(self, version="1.2.2", flags=(), env=None):
        """The publisher, given the parts' own sums as recorded unless env says otherwise."""
        result = subprocess.run([sys.executable, "-I", str(ROOT / "scripts/publish-desktop-manifest.py"),
                                 version, URI, "--parts", str(self.parts), "--address", ADDRESS, *flags],
                                env={**self.env, "FILES_SHA256": self.recorded(), **(env or {})}, capture_output=True,
                                text=True, timeout=15)
        return result, self.state()

    def seed_live(self, live):
        self.state_path.write_text(json.dumps(dict(objects={URI: dict(generation=7, data=json.dumps(live))})))

    def harness_only(self, version="1.2.1"):
        """A manifest from before the bridge: the old desktop-* keys alone, Tim's entries under their names."""
        return {key.replace("tim-", "desktop-", 1): dict(entry, version=version) for key, entry in self.entries.items()}

    def test_parts_are_tims_six_with_its_nine_keys_and_nothing_of_the_bridge(self):
        publisher = fixture.publisher
        self.assertEqual(len(publisher.PARTS), 6)
        self.assertEqual(set().union(*publisher.PARTS.values()), set(publisher.verification.KEYS))
        self.assertEqual(len(publisher.verification.KEYS), 9)
        self.assertTrue(all(key.startswith("tim-") for key in publisher.verification.KEYS))
        for name in ("BRIDGE_PARTS", "parts_for", "require_update_pair"):
            self.assertFalse(hasattr(publisher, name), name)
        for name in ("BRIDGE_KEYS", "keys_for"):
            self.assertFalse(hasattr(publisher.verification, name), name)

    # The bridge release (1.4.77) put the first tim-* keys beside the desktop-* ones: a manifest without them is one it
    # never reached, and nothing writes the desktop-* keys again.
    def test_a_manifest_with_no_tim_key_is_refused_in_preflight_and_publication(self):
        for initialize in ((), ("--allow-initialize",)):
            for flags in ((), ("--check-only",)):
                with self.subTest(flags=initialize + flags):
                    self.seed_live(dict(self.harness_only(), **{"other-product": {"keep": True}}))
                    result, state = self.run_publisher(flags=initialize + flags)
                    self.assertNotEqual(result.returncode, 0)
                    self.assertIn("has no tim-* key", result.stderr)
                    self.assertEqual(state["objects"][URI]["generation"], 7)

    def test_a_desktop_part_is_refused_before_gcs(self):
        for name, part in (("harness-linux-x64.json", {"desktop-linux-x64": self.entries["tim-linux-x64"]}),
                           ("linux-x64.json", dict(json.loads((self.parts / "linux-x64.json").read_text()),
                                                   **{"desktop-linux-x64": self.entries["tim-linux-x64"]}))):
            with self.subTest(name=name):
                make_parts(self.parts, "1.2.2", ADDRESS, self.signer)
                (self.parts / name).write_text(json.dumps(part))
                result, state = self.run_publisher()
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(state.get("calls", []), [])
                (self.parts / "harness-linux-x64.json").unlink(missing_ok=True)

    # The disposable-bucket check (publication-test) proves the same refusal against real GCS, before any write.
    def test_the_live_bucket_check_refuses_a_desktop_part(self):
        text = (ROOT / "scripts/check-desktop-publication-gcs.py").read_text()
        parts = text.split('(parts / "harness-linux-x64.json").write_text(', 1)
        self.assertEqual(len(parts), 2, "the live check writes no desktop-* part")
        written, after = parts[1].split("\n", 1)
        self.assertIn('"desktop-linux-x64"', written)
        case = after.split("PASS:", 1)[0]
        self.assertIn('must_reject(lambda: publisher.publish(uri, "0.0.4", parts, recorded, never))', case)
        self.assertIn("assert publisher.read_live(uri) == (live, generation)", case)

    def test_the_bridges_flags_are_gone(self):
        for flags in (("--bridge",), ("--check-only", "--bridge"), ("--check-only", "--update-pair", "a" * 40),
                      ("--check-only", "--candidate")):
            with self.subTest(flags=flags):
                result, state = self.run_publisher(flags=flags)
                self.assertEqual(result.returncode, 2)
                self.assertIn("unrecognized arguments", result.stderr)
                self.assertEqual(state.get("calls", []), [])

    def test_after_the_bridge_the_old_keys_stay_frozen(self):
        old = self.harness_only("1.2.1")
        self.seed_live(dict(old, **{key: dict(entry, version="1.2.1") for key, entry in self.entries.items()}))
        result, state = self.run_publisher()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        live = json.loads(state["objects"][URI]["data"])
        self.assertEqual({key: live[key] for key in old}, old)
        self.assertEqual({key: live[key]["version"] for key in self.entries}, dict.fromkeys(self.entries, "1.2.2"))

    def test_complete_manifest_is_written_once_and_preserves_other_keys(self):
        result, state = self.run_publisher()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("Published all 9 Desktop 1.2.2 entries", result.stdout)
        live = json.loads(state["objects"][URI]["data"])
        self.assertEqual(live["other-product"], {"keep": True})
        self.assertEqual(len(self.entries), 9)
        self.assertEqual({key: live[key] for key in self.entries}, self.entries)
        for key, part in (("tim-linux-x64", "linux-x64.json"), ("tim-linux-arm64", "linux-arm64.json")):
            self.assertEqual(live[key]["signature"], json.loads((self.parts / part).read_text())[key]["signature"])
        writes = [call for call in state["calls"] if call[:2] == ["storage", "cp"] and call[-1] == URI]
        self.assertEqual(len(writes), 1)
        self.assertIn("--if-generation-match=7", writes[0])
        self.assertEqual(state["objects"][URI]["generation"], 8)

    # The manifest names only files a job recorded (#6365).
    AGAIN = "nothing was published: start a new run; a release goes out as the next version"

    def assert_not_published(self, recorded, *says):
        result, state = self.run_publisher(env={"FILES_SHA256": recorded})
        self.assertEqual(result.returncode, 1, result.stdout)
        for text in (*says, self.AGAIN):
            self.assertIn(text, result.stderr)
        # Before the live manifest is even read.
        self.assertEqual(state.get("calls", []), [])

    def test_a_part_that_differs_from_what_its_job_recorded_is_not_published(self):
        recorded = self.recorded()
        for name, keys in fixture.publisher.PARTS.items():
            for key in sorted(keys):
                with self.subTest(part=name, key=key):
                    make_parts(self.parts, "1.2.2", ADDRESS, self.signer)
                    part = json.loads((self.parts / name).read_text())
                    part[key]["sha256"] = hashlib.sha256(b"another file").hexdigest()
                    (self.parts / name).write_text(json.dumps(part))
                    self.assert_not_published(recorded, f"{NAMES[key]} is not the file its job recorded",
                                              part[key]["sha256"])

    def test_a_missing_sum_names_the_job_that_owed_it_and_what_to_do(self):
        windows = "sign-windows (build-windows while Windows signing is off)"
        for name in NAMES.values():
            job = "build-macos" if "macos" in name else "sign-linux" if "linux" in name else windows
            for sum in (None, ""):
                with self.subTest(name=name, sum=sum):
                    self.assert_not_published(self.recorded(**{name: sum}), f"{job} handed on no sha256 of {name}")
        self.installer(built="1.2.1")
        self.assert_not_published(self.recorded(**{"Tim-install.exe": None}),
                                  "windows-installer handed on no sha256 of Tim-install.exe")

    def test_no_sums_at_all_are_refused_for_a_build_and_for_a_reused_candidate(self):
        for recorded in ("", " \n "):
            with self.subTest(recorded=recorded):
                self.assert_not_published(recorded, "no job handed on a sha256: not the ones that made the files, "
                                          "nor preflight for a reused candidate")

    def test_recorded_sums_have_one_form_and_name_each_file_once(self):
        name = "Tim-linux-x64.AppImage"
        plain = self.entries["tim-linux-x64"]["sha256"]
        right = "".join(f"{character}." for character in plain)
        for sum in (plain, right[:-1], right + "0.", right.upper(), plain[:32] + right[64:]):
            with self.subTest(sum=sum):
                self.assert_not_published(self.recorded(**{name: sum}), f"{name} is not the file its job recorded")
        extra = "the recorded sums do not name each file once"
        self.assert_not_published(f"{self.recorded()} {name}={right}", extra)
        self.assert_not_published(self.recorded(**{"Tim-other.zip": right}), extra)

    def test_the_order_the_sums_come_in_does_not_matter(self):
        result, _ = self.run_publisher(env={"FILES_SHA256": "\n".join(reversed(self.recorded().split()))})
        self.assertEqual(result.returncode, 0, result.stderr)

    # promote and every upload write a file's address from the two values publish is given (#6365).
    def test_a_file_at_another_address_is_not_published(self):
        for keys in fixture.publisher.PARTS.values():
            for key in sorted(keys):
                right = self.entries[key]["url"]
                self.assertEqual(right, f"{ADDRESS}/{NAMES[key]}")
                other = next(entry["url"] for entry in self.entries.values() if entry["url"] != right)
                for url in (right.replace("1.2.2", "1.2.1"), right.replace("fixture.invalid", "example.com"), right + "?generation=7",
                            right + "/", right.replace("https", "HTTPS"), other):
                    entries = {**self.entries, key: dict(self.entries[key], url=url)}
                    with self.subTest(key=key, url=url), self.assertRaises(ValueError) as refused:
                        fixture.publisher.require_address(entries, ADDRESS)
                    for text in (f"{NAMES[key]} is not at the address of this release", repr(url), right, self.AGAIN):
                        self.assertIn(text, str(refused.exception))
        self.installer(url=f"{ADDRESS}/Tim-other.exe")
        self.assert_not_published(self.recorded(), "Tim-install.exe is not at the address of this release")

    def test_no_address_or_another_one_publishes_nothing(self):
        for address in ("", "/", "https://fixture.invalid/1.2.3", ADDRESS + "/"):
            with self.subTest(address=address):
                result, state = self.run_publisher(flags=("--address", address))
                self.assertEqual(result.returncode, 1, result.stdout)
                self.assertIn("is not at the address of this release", result.stderr)
                self.assertEqual(state.get("calls", []), [])
        result = subprocess.run([sys.executable, "-I", str(ROOT / "scripts/publish-desktop-manifest.py"), "1.2.2", URI, "--parts",
                                 str(self.parts)], env=self.env, capture_output=True, text=True, timeout=15)
        self.assertEqual(result.returncode, 2, result.stdout)
        self.assertIn("publication requires --parts and --address", result.stderr)

    # Every Tim-install.exe the releases made carries our signature, so the signature cannot say which one is the last:
    # a file an earlier release built goes out again only when it is exactly the live entry's (#6348).
    def installer(self, **change):
        """This release's installer part, changed: None takes a field out."""
        path = self.parts / "windows-x64.json"
        part = json.loads(path.read_text())
        entry = dict(part["tim-windows-installer"], **change)
        part["tim-windows-installer"] = {key: value for key, value in entry.items() if value is not None}
        path.write_text(json.dumps(part))

    def live_installer(self, **change):
        live = json.loads(self.state()["objects"][URI]["data"])
        entry = dict(live["tim-windows-installer"], **change)
        live["tim-windows-installer"] = {key: value for key, value in entry.items() if value is not None}
        self.seed_live(live)

    def test_the_last_installer_and_a_new_one_are_published(self):
        size, digest = 549152, "3" * 64
        for case, live, part in (
                ("the last one, built by the last release", dict(built=None), dict(built="1.2.1")),
                ("the last one, kept before", dict(built="1.1.9"), dict(built="1.1.9")),
                ("a new one", dict(built="1.1.9"), dict(built="1.2.2", size=7, sha256="4" * 64))):
            with self.subTest(case=case):
                self.seed()
                make_parts(self.parts, "1.2.2", ADDRESS, self.signer)
                self.live_installer(size=size, sha256=digest, **live)
                self.installer(**{"size": size, "sha256": digest, **part})
                result, state = self.run_publisher()
                self.assertEqual(result.returncode, 0, result.stderr)
                published = json.loads(state["objects"][URI]["data"])["tim-windows-installer"]
                self.assertEqual((published["version"], published["built"]), ("1.2.2", part["built"]))

    def test_an_older_installer_of_ours_is_refused(self):
        size, digest = 549152, "3" * 64
        for case, live, part, why in (
                ("an older file", dict(built="1.1.9"), dict(built="1.1.8", sha256="4" * 64, size=7), "sha256"),
                ("an older file under the last one's version", dict(built="1.1.9"), dict(sha256="4" * 64), "sha256"),
                ("another size", dict(built="1.1.9"), dict(size=7), "size"),
                ("another built version", dict(built="1.1.9"), dict(built="1.1.8"), "built"),
                ("against a live entry without built", dict(built=None), dict(built="1.1.9"), "built")):
            with self.subTest(case=case):
                self.seed()
                make_parts(self.parts, "1.2.2", ADDRESS, self.signer)
                self.live_installer(size=size, sha256=digest, **live)
                self.installer(**{"size": size, "sha256": digest, "built": "1.1.9", **part})
                result, state = self.run_publisher()
                self.assertEqual(result.returncode, 1, result.stdout)
                self.assertIn("tim-windows-installer", result.stderr)
                self.assertIn(why, result.stderr)
                self.assertEqual(state["objects"][URI]["generation"], 7)

    def test_a_kept_installer_needs_a_live_one(self):
        live = json.loads(self.state()["objects"][URI]["data"])
        for entry in (None, "an entry"):
            with self.subTest(entry=entry):
                self.seed_live({**{key: value for key, value in live.items() if key != "tim-windows-installer"},
                                **({"tim-windows-installer": entry} if entry else {})})
                self.installer(built="1.2.1")
                result, state = self.run_publisher()
                self.assertEqual(result.returncode, 1, result.stdout)
                self.assertIn("tim-windows-installer", result.stderr)
                self.assertEqual(state["objects"][URI]["generation"], 7)

    def test_an_installer_part_says_which_release_built_it(self):
        for built in (None, "", "1.2", "v1.2.1", "1.2.3", 7):
            with self.subTest(built=built):
                make_parts(self.parts, "1.2.2", ADDRESS, self.signer)
                self.installer(built=built)
                result, state = self.run_publisher()
                self.assertEqual(result.returncode, 1, result.stdout)
                self.assertRegex(result.stderr, "tim-windows-installer: .*built")
                self.assertEqual(state["objects"][URI]["generation"], 7)

    def test_another_manifest_than_the_live_one_takes_a_kept_installer(self):
        # A dry run's manifest is not the one the file was kept from: it starts empty, or holds an older release.
        for there in (False, True):
            with self.subTest(there=there):
                self.seed()
                if not there:
                    self.state_path.write_text(json.dumps({"objects": {}}))
                self.installer(built="1.1.9")
                result, state = self.run_publisher(flags=("--allow-initialize",))
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(json.loads(state["objects"][URI]["data"])["tim-windows-installer"]["built"], "1.1.9")

    def test_duplicate_and_superseded_versions_fail_in_preflight_and_publication(self):
        for live_version in ("1.2.2", "1.2.3", "1.10.0"):
            for flags in ((), ("--check-only",)):
                with self.subTest(live_version=live_version, flags=flags):
                    self.seed(live_version)
                    result, state = self.run_publisher(flags=flags)
                    self.assertNotEqual(result.returncode, 0)
                    self.assertIn("not newer", result.stderr)
                    self.assertEqual(state["objects"][URI]["generation"], 7)

    def test_all_live_desktop_versions_are_checked(self):
        # Tim's keys and the frozen old ones alike: a release is newer than every version an install could be on.
        for key in ("tim-linux-arm64", "desktop-linux-arm64"):
            with self.subTest(key=key):
                self.seed()
                state = self.state()
                live = json.loads(state["objects"][URI]["data"])
                live[key] = dict(self.entries["tim-linux-arm64"], version="1.2.9")
                state["objects"][URI]["data"] = json.dumps(live)
                self.state_path.write_text(json.dumps(state))
                result, state = self.run_publisher()
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("not newer", result.stderr)
                self.assertEqual(state["objects"][URI]["generation"], 7)

    def test_missing_extra_wrong_platform_and_mixed_version_parts_fail_before_gcs(self):
        for change in ("missing", "extra", "wrong-platform", "old-shape", "mixed-version", "bad-hash", "bad-size", "no-signature"):
            with self.subTest(change=change):
                self.seed()
                make_parts(self.parts, "1.2.2", ADDRESS, self.signer)
                path = self.parts / "linux-arm64.json"
                part = json.loads(path.read_text())
                if change == "missing":
                    path.unlink()
                elif change == "extra":
                    (self.parts / "extra.json").write_text("{}")
                else:
                    if change == "wrong-platform": part = {"tim-linux-x64": part["tim-linux-arm64"]}
                    # Tim's part holding the old key: an old install would take a Tim-shaped AppImage it cannot use.
                    if change == "old-shape": part = {"desktop-linux-arm64": part["tim-linux-arm64"]}
                    if change == "mixed-version": part["tim-linux-arm64"]["version"] = "1.2.1"
                    if change == "bad-hash": part["tim-linux-arm64"]["sha256"] = "invalid"
                    if change == "bad-size": part["tim-linux-arm64"]["size"] = False
                    if change == "no-signature": del part["tim-linux-arm64"]["signature"]
                    path.write_text(json.dumps(part))
                result, state = self.run_publisher()
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(state.get("calls", []), [])
                (self.parts / "extra.json").unlink(missing_ok=True)

    def test_concurrent_writes_and_reads_do_not_replace_external_changes(self):
        for variable in ("FAKE_WRITE_RACE", "FAKE_READ_RACE"):
            with self.subTest(variable=variable):
                self.seed()
                result, state = self.run_publisher(env={variable: "1"})
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(json.loads(state["objects"][URI]["data"]), {"external": "preserved"})
                # Fail closed: one write at most, at the generation checked, and never read and merged again (#5434).
                self.assertIn("changed since it was read (generation 7); nothing was written", result.stderr)
                writes = [call for call in state["calls"] if call[:2] == ["storage", "cp"] and call[-1] == URI]
                self.assertLessEqual(len(writes), 1)
                self.assertTrue(all("--if-generation-match=7" in call for call in writes))

    def test_initialization_is_explicit_and_permission_errors_fail_closed(self):
        for flags, success in (((), False), (("--allow-initialize",), True)):
            self.state_path.write_text(json.dumps({"objects": {}}))
            result, state = self.run_publisher(flags=flags)
            self.assertEqual(result.returncode == 0, success, result.stderr)
        self.seed()
        result, state = self.run_publisher(flags=("--allow-initialize",), env={"FAKE_READ_ERROR": "HTTPError 403: access denied"})
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(state["objects"][URI]["generation"], 7)

    # --allow-initialize starts a manifest that is not there: one that is there but empty is not reset (#5434).
    def test_initialization_never_resets_an_existing_empty_manifest(self):
        state = self.state()
        state["objects"][URI] = dict(generation=7, data="")
        self.state_path.write_text(json.dumps(state))
        result, state = self.run_publisher(flags=("--allow-initialize",))
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("exists but is empty", result.stderr)
        self.assertEqual(state["objects"][URI], dict(generation=7, data=""))

    # The checks against a real bucket call the publisher's and the candidate's helpers by name: each still exists, so a
    # refactor of either never leaves them failing only where a release runs them (#5434).
    def test_the_live_bucket_checks_call_only_helpers_that_exist(self):
        import importlib.util
        def module(name):
            spec = importlib.util.spec_from_file_location(name.replace("-", "_"), ROOT / f"scripts/{name}.py")
            loaded = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(loaded)
            return loaded
        publisher, candidate = module("publish-desktop-manifest"), module("desktop-release-candidate")
        for script, prefixes in (("check-desktop-publication-gcs.py", {"publisher.": publisher}),
                                 ("check-desktop-candidate-gcs.py", {"candidate.publisher.": publisher,
                                                                    "candidate.": candidate})):
            text = (ROOT / "scripts" / script).read_text()
            for prefix, owner in prefixes.items():
                for name in sorted(set(re.findall(r"(?<![\w./-])" + re.escape(prefix) + r"(\w+)", text))):
                    with self.subTest(script=script, name=prefix + name):
                        self.assertTrue(hasattr(owner, name), f"{script} calls {prefix}{name}, which does not exist")

    def test_corrupt_or_empty_live_manifest_is_not_silently_reset(self):
        for payload in ("not json", "[]", "{}", '{"desktop-macos":{"version":"bad"}}'):
            with self.subTest(payload=payload):
                state = self.state()
                state["objects"][URI] = dict(generation=7, data=payload)
                self.state_path.write_text(json.dumps(state))
                result, state = self.run_publisher()
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(state["objects"][URI]["data"], payload)

    def test_real_artifact_upload_commands_skip_the_same_bytes_and_never_overwrite_others(self):
        for script, variable in (("upload-desktop.sh", "ZIP"), ("upload-desktop.sh", "DMG"), ("upload-desktop-linux.sh", "OUTPUT"),
                                 ("upload-desktop-windows.sh", "FILE")):
            with self.subTest(script=script, variable=variable):
                payload = self.root / "artifact"
                payload.write_text("original bytes")
                target = f"harness/desktop/1.2.2/{variable}"
                env = dict(self.env, **{variable: str(payload)}, GCS_BUCKET="fixture-bucket", GCS_PATH=target, DMG_GCS_PATH=target)
                command = ["bash", "-eu", "-c", artifact_upload_script(script, variable)]
                first = subprocess.run(command, env=env, capture_output=True, text=True, timeout=5)
                self.assertEqual(first.returncode, 0, first.stderr)
                # A rerun with the bytes already there skips the upload: a rerun of the release is safe.
                again = subprocess.run(command, env=env, capture_output=True, text=True, timeout=5)
                self.assertEqual(again.returncode, 0, again.stderr)
                self.assertIn(f"already uploaded: gs://fixture-bucket/{target}", again.stdout)
                payload.write_text("replacement bytes")
                second = subprocess.run(command, env=env, capture_output=True, text=True, timeout=5)
                self.assertNotEqual(second.returncode, 0)
                self.assertIn(f"gs://fixture-bucket/{target} already holds different bytes", second.stderr)
                self.assertEqual(self.state()["objects"][f"gs://fixture-bucket/{target}"]["data"], "original bytes")


if __name__ == "__main__":
    unittest.main()

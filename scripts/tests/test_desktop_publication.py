"""Execute the real publisher/upload commands against a disposable object store."""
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
SHA = "a" * 40
PAIR_PATH = ".github/workflows/desktop-update-pair.yml"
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
        self.entries = make_parts(self.parts, "1.2.2", "https://fixture.invalid/1.2.2", self.signer)
        bindir = self.root / "bin"
        bindir.mkdir()
        client = bindir / "gcloud"
        client.write_text(GCLOUD)
        client.chmod(0o755)
        # gh: logs its arguments, answers what the test put in gh-answer.json.
        (bindir / "gh").write_text(f"#!{sys.executable} -I\n" + r'''import json, os, sys
from pathlib import Path
root = Path(os.environ["FAKE_GH_ROOT"])
with (root / "gh.log").open("a") as log:
    log.write(json.dumps(sys.argv[1:]) + "\n")
answer = root / "gh-answer.json"
if not answer.exists():
    sys.exit("gh: HTTP 403: Resource not accessible by integration")
sys.stdout.write(answer.read_text())
''')
        (bindir / "gh").chmod(0o755)
        self.state_path = self.root / "cloud.json"
        self.env = dict(os.environ, PATH=f"{bindir}:{os.environ['PATH']}", FAKE_CLOUD_STATE=str(self.state_path),
                        FAKE_GH_ROOT=str(self.root), GITHUB_REPOSITORY="owner/project")
        self.seed()

    def seed(self, version="1.2.1"):
        live = {key: dict(entry, version=version) for key, entry in self.entries.items()}
        live["other-product"] = {"keep": True}
        self.state_path.write_text(json.dumps(dict(objects={URI: dict(generation=7, data=json.dumps(live))})))

    def state(self):
        return json.loads(self.state_path.read_text())

    def run_publisher(self, version="1.2.2", flags=(), env=None):
        result = subprocess.run([sys.executable, "-I", str(ROOT / "scripts/publish-desktop-manifest.py"),
                                 version, URI, "--parts", str(self.parts), *flags],
                                env=dict(self.env, **(env or {})), capture_output=True, text=True, timeout=15)
        return result, self.state()

    def seed_live(self, live):
        self.state_path.write_text(json.dumps(dict(objects={URI: dict(generation=7, data=json.dumps(live))})))

    def harness_only(self, version="1.2.1"):
        """A manifest from before Tim: the old keys alone, which every install from before Tim reads."""
        bridge = make_parts(self.root / "old", version, "https://fixture.invalid/old", self.signer, bridge=True)
        return {key: entry for key, entry in bridge.items() if key.startswith("desktop-")}

    def test_parts_are_tims_keys_and_the_bridge_adds_the_old_ones(self):
        publisher = fixture.publisher
        self.assertEqual(set().union(*publisher.PARTS.values()), set(publisher.verification.KEYS))
        self.assertEqual(set().union(*publisher.BRIDGE_PARTS.values()), set(publisher.verification.BRIDGE_KEYS))
        self.assertEqual(publisher.parts_for(False), publisher.PARTS)
        self.assertEqual(publisher.parts_for(True), dict(publisher.PARTS, **publisher.BRIDGE_PARTS))
        self.assertFalse(set(publisher.PARTS) & set(publisher.BRIDGE_PARTS))

    def test_the_bridge_publishes_both_shapes_in_one_write_over_a_manifest_from_before_tim(self):
        old = self.harness_only()
        self.seed_live(dict(old, **{"other-product": {"keep": True}}))
        entries = make_parts(self.parts, "1.2.2", "https://fixture.invalid/1.2.2", self.signer, bridge=True)
        self.answer([self.passed_run()])
        for flags in (("--check-only", "--bridge", "--update-pair", SHA), ("--bridge",)):
            with self.subTest(flags=flags):
                result, state = self.run_publisher(flags=flags)
                self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        live = json.loads(state["objects"][URI]["data"])
        self.assertEqual({key: live[key] for key in entries}, entries)
        self.assertEqual(len(entries), 18)
        self.assertEqual(live["other-product"], {"keep": True})
        # One write of the manifest; gcs_manifest.py's pinned read is a copy from it, not to it.
        self.assertEqual(len([call for call in state["calls"] if call[:2] == ["storage", "cp"] and call[-1] == URI]), 1)

    def answer(self, runs):
        (self.root / "gh-answer.json").write_text(json.dumps({"total_count": len(runs), "workflow_runs": runs}))

    @staticmethod
    def passed_run(**change):
        run = dict(id=4242, head_sha=SHA, status="completed", conclusion="success", path=PAIR_PATH,
                   event="workflow_dispatch", display_title="Desktop update pair from the newest release",
                   html_url="https://github.com/owner/project/actions/runs/4242")
        run.update(change)
        return run

    def gh_calls(self):
        log = self.root / "gh.log"
        return [json.loads(line) for line in log.read_text().splitlines()] if log.exists() else []

    def bridge_preflight(self):
        self.seed_live(self.harness_only())
        return self.run_publisher(flags=("--check-only", "--bridge", "--update-pair", SHA))

    # The bridge moves every install from before Tim: it is released only from a commit whose update pair passed
    # (desktop/RELEASE.md, "Tim: the bridge release"), found with one call to GitHub.
    def test_the_bridges_preflight_finds_a_passed_update_pair_for_the_exact_commit_in_one_call(self):
        self.answer([self.passed_run()])
        result, state = self.bridge_preflight()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("update pair passed for " + SHA + ": run 4242 (Desktop update pair from the newest release), "
                      "https://github.com/owner/project/actions/runs/4242", result.stdout)
        self.assertEqual(self.gh_calls(), [[
            "api", f"repos/owner/project/actions/workflows/desktop-update-pair.yml/runs?head_sha={SHA}&status=success&per_page=10"]])
        self.assertEqual(state["objects"][URI]["generation"], 7)

    def test_the_bridges_preflight_refuses_without_a_passed_update_pair_saying_why(self):
        for runs in ([], [self.passed_run(head_sha="b" * 40)], [self.passed_run(conclusion="failure")],
                     [self.passed_run(status="in_progress", conclusion=None)],
                     [self.passed_run(path=".github/workflows/other.yml")],
                     # A pull_request run reports the PR head's SHA but runs the base branch's workflow file: only
                     # a dispatch runs the pair as the release commit holds it.
                     [self.passed_run(event="pull_request")], [self.passed_run(event="pull_request_target")],
                     # A pass from a hand-picked N-1 (old_tag) proves an update from that release, not from the newest
                     # one the commit contains, which installs now run.
                     [self.passed_run(display_title="Desktop update pair from v1.4.10_desktop")],
                     [self.passed_run(display_title="Desktop update pair from the newest release ")],
                     [self.passed_run(display_title=None)]):
            with self.subTest(runs=runs):
                self.answer(runs)
                result, _ = self.bridge_preflight()
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(f"no successful desktop-update-pair.yml run for {SHA}", result.stderr)
                self.assertIn("titled 'Desktop update pair from the newest release'", result.stderr)
        (self.root / "gh-answer.json").unlink()
        result, _ = self.bridge_preflight()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("could not ask GitHub for the update pair's runs", result.stderr)
        self.assertIn("HTTP 403", result.stderr)

    # A candidate (--prepare) writes only under harness/desktop-candidates/, never a live key: its bridge preflight
    # asks GitHub nothing. The update pair guards the step that can't be undone, the bridge's own publication.
    def test_a_candidates_bridge_preflight_asks_for_no_update_pair(self):
        self.seed_live(self.harness_only())
        result, _ = self.run_publisher(flags=("--check-only", "--bridge", "--candidate"))
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(self.gh_calls(), [])
        self.assertIn("a candidate", result.stdout)
        result, _ = self.run_publisher(flags=("--bridge", "--candidate"))
        self.assertEqual(result.returncode, 2)
        self.assertIn("--candidate is only a check", result.stderr)

    def test_the_bridges_preflight_needs_the_commit_and_no_other_release_asks(self):
        self.seed_live(self.harness_only())
        result, _ = self.run_publisher(flags=("--check-only", "--bridge"))
        self.assertEqual(result.returncode, 2)
        self.assertIn("--bridge --check-only needs --update-pair <the release commit>, or --candidate", result.stderr)
        for sha in ("a" * 39, "A" * 40, "main"):
            result, _ = self.run_publisher(flags=("--check-only", "--bridge", "--update-pair", sha))
            self.assertNotEqual(result.returncode, 0)
        self.seed()
        result, _ = self.run_publisher(flags=("--check-only",))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.gh_calls(), [])

    def test_the_first_release_with_tims_keys_must_be_the_bridge(self):
        self.seed_live(self.harness_only())
        for flags in ((), ("--check-only",)):
            with self.subTest(flags=flags):
                result, state = self.run_publisher(flags=flags)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("must be the bridge", result.stderr)
                self.assertEqual(state["objects"][URI]["generation"], 7)

    def test_after_the_bridge_the_old_keys_stay_frozen(self):
        old = self.harness_only("1.2.1")
        self.seed_live(dict(old, **{key: dict(entry, version="1.2.1") for key, entry in self.entries.items()}))
        result, state = self.run_publisher()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        live = json.loads(state["objects"][URI]["data"])
        self.assertEqual({key: live[key] for key in old}, old)
        self.assertEqual({key: live[key]["version"] for key in self.entries}, dict.fromkeys(self.entries, "1.2.2"))
        make_parts(self.parts, "1.2.3", "https://fixture.invalid/1.2.3", self.signer, bridge=True)
        self.answer([self.passed_run()])
        for flags in (("--bridge",), ("--check-only", "--bridge", "--update-pair", SHA)):
            with self.subTest(flags=flags):
                result, state = self.run_publisher("1.2.3", flags=flags)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("already published", result.stderr)
                self.assertEqual(state["objects"][URI]["generation"], 8)

    def test_parts_must_be_the_shape_the_release_declares(self):
        self.seed_live(self.harness_only())
        result, state = self.run_publisher(flags=("--bridge",))
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("missing=", result.stderr)
        self.seed()
        make_parts(self.parts, "1.2.2", "https://fixture.invalid/1.2.2", self.signer, bridge=True)
        result, state = self.run_publisher()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("extra=", result.stderr)
        self.assertEqual(state.get("calls", []), [])

    def test_complete_manifest_is_written_once_and_preserves_other_keys(self):
        result, state = self.run_publisher()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        live = json.loads(state["objects"][URI]["data"])
        self.assertEqual(live["other-product"], {"keep": True})
        self.assertEqual({key: live[key] for key in self.entries}, self.entries)
        for key, part in (("tim-linux-x64", "linux-x64.json"), ("tim-linux-arm64", "linux-arm64.json")):
            self.assertEqual(live[key]["signature"], json.loads((self.parts / part).read_text())[key]["signature"])
        writes = [call for call in state["calls"] if call[:2] == ["storage", "cp"] and call[-1] == URI]
        self.assertEqual(len(writes), 1)
        self.assertIn("--if-generation-match=7", writes[0])
        self.assertEqual(state["objects"][URI]["generation"], 8)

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
                make_parts(self.parts, "1.2.2", "https://fixture.invalid/1.2.2", self.signer)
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

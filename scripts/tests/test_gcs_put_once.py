"""The one check before every versioned upload (#5382): nothing there uploads, the same sha-256 skips, different bytes
fail and are never overwritten. Every case runs the real helper against a fake object store on disk."""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest

ROOT = Path(__file__).resolve().parents[2]
HELPER = ROOT / "scripts/gcs_put_once.py"
DST = "gs://fixture-bucket/harness/desktop/1.2.3/Harness-macos.zip"
IMMUTABLE = "public, max-age=31536000, immutable"

# A bucket on disk: state.json maps each gs:// path to its generation and hex bytes, and logs every call.
STORE = f"#!{sys.executable} -I\n" + r'''import json, os, sys
from pathlib import Path
path = Path(os.environ['FAKE_STORE'])
state = json.loads(path.read_text())
args = sys.argv[1:]
state['calls'].append(args)
objects = state['objects']
def done(code=0, message=''):
    path.write_text(json.dumps(state))
    if message:
        print(message, file=sys.stderr)
    sys.exit(code)
if args[:3] == ['storage', 'objects', 'describe']:
    if os.environ.get('FAKE_DESCRIBE_ERROR'):
        done(1, os.environ['FAKE_DESCRIBE_ERROR'])
    obj = objects.get(args[3])
    if obj is None:
        done(1, f'ERROR: (gcloud.storage.objects.describe) {args[3]} not found: 404.')
    print(json.dumps({'generation': str(obj['generation']), 'size': len(bytes.fromhex(obj['data']))}))
    done()
if args[:2] == ['storage', 'cat']:
    if os.environ.get('FAKE_CAT_HANG'):
        sys.stdout.buffer.write(b'part of an object')
        sys.stdout.flush()
        import time
        time.sleep(60)
    uri, generation = args[2].rsplit('#', 1)
    obj = objects.get(uri)
    if obj is None or str(obj['generation']) != generation:
        done(1, 'HTTPError 404: generation gone')
    sys.stdout.buffer.write(bytes.fromhex(obj['data']))
    done()
if args[:2] == ['storage', 'cp']:
    source, target = [arg for arg in args[2:] if not arg.startswith('--')]
    race = os.environ.get('FAKE_RACE')
    if race is not None and target not in objects:
        objects[target] = {'generation': 5, 'data': race}
    match = next((arg.split('=', 1)[1] for arg in args if arg.startswith('--if-generation-match=')), None)
    current = objects.get(target, {}).get('generation', 0)
    if match is not None and int(match) != current:
        done(1, 'HTTPError 412: At least one of the pre-conditions you specified did not hold.')
    if source.startswith('gs://'):
        data = objects[source.split('#')[0]]['data']
    else:
        data = Path(source).read_bytes().hex()
    objects[target] = {'generation': current + 1, 'data': data}
    done()
done(97, 'unexpected gcloud call: ' + repr(args))
'''


def load_helper():
    spec = importlib.util.spec_from_file_location("gcs_put_once", HELPER)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class PutOnceTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        bindir = self.root / "bin"
        bindir.mkdir()
        (bindir / "gcloud").write_text(STORE)
        (bindir / "gcloud").chmod(0o755)
        self.store = self.root / "state.json"
        self.store.write_text(json.dumps({"objects": {}, "calls": []}))
        self.env = dict(os.environ, PATH=f"{bindir}{os.pathsep}{os.environ['PATH']}", FAKE_STORE=str(self.store))
        self.file = self.root / "Harness macos.zip"
        self.file.write_bytes(b"first build")

    def state(self):
        return json.loads(self.store.read_text())

    def seed(self, data, generation=3):
        state = self.state()
        state["objects"][DST] = {"generation": generation, "data": data.hex()}
        self.store.write_text(json.dumps(state))

    def put(self, *extra, **env):
        return subprocess.run([sys.executable, "-I", str(HELPER), str(self.file), DST, *extra],
                              env=dict(self.env, **env), capture_output=True, text=True, timeout=20)

    def calls(self, verb):
        return [call for call in self.state()["calls"] if call[:2] == ["storage", verb]]

    def test_nothing_there_uploads_create_only_with_the_immutable_cache_header(self):
        result = self.put()
        self.assertEqual(result.returncode, 0, result.stderr)
        sha = hashlib.sha256(b"first build").hexdigest()
        self.assertIn(f">> uploaded {DST} (11 bytes, sha256={sha})", result.stdout)
        cp, = self.calls("cp")
        self.assertIn("--if-generation-match=0", cp)
        self.assertIn(f"--cache-control={IMMUTABLE}", cp)
        self.assertEqual(self.state()["objects"][DST]["data"], b"first build".hex())

    def test_a_part_carries_its_own_headers(self):
        result = self.put("--cache-control", "no-cache, no-store, must-revalidate", "--content-type", "application/json")
        self.assertEqual(result.returncode, 0, result.stderr)
        cp, = self.calls("cp")
        self.assertIn("--cache-control=no-cache, no-store, must-revalidate", cp)
        self.assertIn("--content-type=application/json", cp)

    def test_the_same_bytes_already_there_skip_and_log(self):
        self.seed(b"first build")
        result = self.put()
        self.assertEqual(result.returncode, 0, result.stderr)
        sha = hashlib.sha256(b"first build").hexdigest()
        self.assertIn(f">> already uploaded: {DST} (sha256={sha}); skipped", result.stdout)
        self.assertEqual(self.calls("cp"), [])
        self.assertEqual(self.state()["objects"][DST]["generation"], 3)

    def test_different_bytes_fail_loudly_naming_the_path_and_never_overwrite(self):
        for there in (b"other build", b"a rebuilt, longer image"):
            with self.subTest(there=there):
                self.seed(there)
                result = self.put()
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(f"error: {DST} already holds different bytes", result.stderr)
                self.assertIn(hashlib.sha256(b"first build").hexdigest(), result.stderr)
                self.assertIn("nothing was overwritten", result.stderr)
                self.assertEqual(self.calls("cp"), [])
                self.assertEqual(self.state()["objects"][DST], {"generation": 3, "data": there.hex()})

    def test_a_different_size_fails_without_reading_the_object(self):
        self.seed(b"a rebuilt, longer image")
        result = self.put()
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.calls("cat"), [])
        self.assertIn("23 bytes", result.stderr)

    def test_a_read_failure_stops_and_is_never_taken_for_nothing_there(self):
        for message in ("HTTPError 503: backend error", "Unable to read file [/creds/wif.json]: file not found"):
            with self.subTest(message=message):
                result = self.put(FAKE_DESCRIBE_ERROR=message)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(message, result.stderr)
                self.assertEqual(self.calls("cp"), [])

    def test_only_gclouds_not_found_reads_as_nothing_there(self):
        # A status code inside the path is no answer: version 1.404.0, a 403 on it, must stop.
        message = "HTTPError 403: caller lacks storage.objects.get on gs://fixture-bucket/harness/desktop/1.404.0/x"
        result = self.put(FAKE_DESCRIBE_ERROR=message)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(message, result.stderr)
        self.assertEqual(self.calls("cp"), [])

    def test_the_hash_the_caller_wrote_down_must_still_be_the_files(self):
        result = self.put("--sha256", "0" * 64)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("no longer matches", result.stderr)
        self.assertEqual(self.state()["calls"], [])
        sha = hashlib.sha256(b"first build").hexdigest()
        self.assertEqual(self.put("--sha256", sha).returncode, 0)

    def test_a_source_that_reads_as_a_flag_is_refused_before_any_call(self):
        helper = load_helper()
        with self.assertRaises(ValueError):
            helper.put_once("--recursive", DST, size=1, sha256="0" * 64, run=self.fail)

    def read_back(self, **env):
        helper = load_helper()
        self.seed(b"first build")
        old = os.environ.copy()
        os.environ.update(self.env, **env)
        try:
            return helper.read_sha256(f"{DST}#3", timeout=1)
        finally:
            os.environ.clear()
            os.environ.update(old)

    def test_a_stalled_read_back_is_stopped_at_its_timeout(self):
        started = time.monotonic()
        with self.assertRaisesRegex(RuntimeError, "timed out after 1 s"):
            self.read_back(FAKE_CAT_HANG="1")
        self.assertLess(time.monotonic() - started, 20)

    def test_a_failed_read_back_says_why(self):
        self.assertEqual(self.read_back(), hashlib.sha256(b"first build").hexdigest())
        helper = load_helper()
        old = os.environ.copy()
        os.environ.update(self.env)
        try:
            with self.assertRaisesRegex(RuntimeError, "HTTPError 404: generation gone"):
                helper.read_sha256(f"{DST}#9", timeout=5)
        finally:
            os.environ.clear()
            os.environ.update(old)

    def test_a_writer_that_wins_the_race_is_read_again(self):
        # The store is empty at the check; another writer creates the object before this create-only copy lands.
        result = self.put(FAKE_RACE=b"first build".hex())
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("already uploaded", result.stdout)
        self.assertEqual(self.state()["objects"][DST], {"generation": 5, "data": b"first build".hex()})
        state = self.state()
        del state["objects"][DST]
        self.store.write_text(json.dumps(state))
        result = self.put(FAKE_RACE=b"other build".hex())
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("already holds different bytes", result.stderr)
        self.assertEqual(self.state()["objects"][DST], {"generation": 5, "data": b"other build".hex()})

    def test_a_missing_file_or_a_destination_that_is_no_object_uploads_nothing(self):
        for source, destination in ((self.root / "missing.zip", DST), (self.file, "harness/desktop/x.zip"),
                                    (self.file, "gs://fixture-bucket/")):
            with self.subTest(source=source, destination=destination):
                result = subprocess.run([sys.executable, "-I", str(HELPER), str(source), destination],
                                        env=self.env, capture_output=True, text=True, timeout=20)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(self.state()["calls"], [])

    def test_a_server_side_copy_compares_the_sha_it_was_given(self):
        helper = load_helper()
        source = "gs://fixture-bucket/harness/desktop-candidates/1-1-x/Harness-macos.zip"
        state = self.state()
        state["objects"][source] = {"generation": 9, "data": b"candidate".hex()}
        self.store.write_text(json.dumps(state))
        sha = hashlib.sha256(b"candidate").hexdigest()
        lines = []
        old = os.environ.copy()
        os.environ.update(self.env)
        try:
            self.assertEqual(helper.put_once(f"{source}#9", DST, size=9, sha256=sha, log=lines.append), "uploaded")
            self.assertEqual(helper.put_once(f"{source}#9", DST, size=9, sha256=sha, log=lines.append), "skipped")
            with self.assertRaisesRegex(helper.Refused, "already holds different bytes"):
                helper.put_once(f"{source}#9", DST, size=9, sha256="0" * 64, log=lines.append)
        finally:
            os.environ.clear()
            os.environ.update(old)
        self.assertEqual(len(self.calls("cp")), 1)
        self.assertIn("already uploaded", lines[-1])


if __name__ == "__main__":
    unittest.main()

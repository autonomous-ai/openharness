"""scripts/check-desktop-candidate-gcs.py, whole, as `test_publication` runs it, against a bucket in memory: what it asks
of a promotion is what promotions do (#6348)."""
import contextlib
import copy
from datetime import datetime, timezone
import fnmatch
import hashlib
import importlib.util
import io
import itertools
import json
import os
from pathlib import Path
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('candidate_gcs_check', ROOT / 'scripts/check-desktop-candidate-gcs.py')
check = importlib.util.module_from_spec(spec)
spec.loader.exec_module(check)
candidate = check.candidate

BUCKET = 'fixture-bucket'
IDENTITY = dict(repository='owner/project', run_id=123, run_attempt=1, source_sha='a' * 40, source_tree='b' * 40, build_inputs={})


class Bucket:
    """What the check asks of gcloud and curl, on a bucket that keeps old versions as the real one does: the bytes of
    each <gs:// address>#<generation>, and the live generation of each address."""

    def __init__(self):
        self.versions, self.live, self.generations = {}, {}, itertools.count(1)

    def read(self, uri):
        version = uri if '#' in uri else f'{uri}#{self.live.get(uri)}'
        if version not in self.versions:
            raise RuntimeError(f'{uri} not found: 404.')
        return self.versions[version]

    def write(self, uri, data, match):
        if match not in (None, str(self.live.get(uri, 0))):
            raise RuntimeError('HTTPError 412: At least one of the pre-conditions you specified did not hold.')
        self.live[uri] = next(self.generations)
        self.versions[f'{uri}#{self.live[uri]}'] = data

    def gcloud(self, *args, timeout=None):
        flags = dict(arg.partition('=')[::2] for arg in args if arg.startswith('--'))
        verb, *paths = [arg for arg in args[1:] if not arg.startswith('--')]
        if verb == 'cp':
            *sources, target = paths
            for source in sources:
                for name in fnmatch.filter(self.live, source) if '*' in source else [source]:
                    data = self.read(name) if name.startswith('gs://') else Path(name).read_bytes()
                    path = target + name.rsplit('/', 1)[1] if target.endswith('/') else target
                    if path.startswith('gs://'):
                        self.write(path, data, flags.get('--if-generation-match'))
                    else:
                        Path(path).write_bytes(data)
            return ''
        if verb == 'rm':
            # One version by its generation, or with --recursive every version there. A live address alone, whose version
            # gcloud keeps, is not what the check asks for.
            gone = [version for version in self.versions
                    if version == paths[0] or ('--recursive' in flags and version.startswith(paths[0]))]
            if not gone:
                raise RuntimeError('The following URLs matched no objects or files')
            for version in gone:
                del self.versions[version]
                uri, _, generation = version.partition('#')
                if str(self.live.get(uri)) == generation:
                    del self.live[uri]
            return ''
        action, *paths = paths
        if action == 'describe':
            data = self.read(paths[0])
            described = dict(generation=paths[0].partition('#')[2] or str(self.live[paths[0]]), size=str(len(data)))
            return described['generation'] if flags['--format'] == 'value(generation)' else json.dumps(described)
        if action == 'update':
            return ''
        if action == 'list':
            # Old versions too: 10 for the 9 files, once one was overwritten (run 52242683054).
            now = datetime.now(timezone.utc).isoformat()
            found = [version.removeprefix(f'gs://{BUCKET}/').split('#') for version in self.versions if fnmatch.fnmatch(version, paths[0])]
            return json.dumps([dict(name=name, generation=generation, timeCreated=now) for name, generation in found])
        raise AssertionError(f'unexpected gcloud call: {args}')

    def sha256(self, uri):
        return hashlib.sha256(self.read(uri)).hexdigest()

    def served(self, url):
        return self.read(url.replace('https://storage.googleapis.com/', 'gs://').replace('?generation=', '#'))

    def download(self, entry, timeout, kept=None):
        data = self.served(entry['url'])
        if kept is not None:
            kept.extend(data)
        return len(data), hashlib.sha256(data), hashlib.blake2b(data)

    def manifest(self, url, timeout):
        data = self.served(url)
        return json.loads(data), hashlib.sha256(data).hexdigest()


class CandidateGcsCheckTests(unittest.TestCase):
    def setUp(self):
        self.bucket = Bucket()
        verification = candidate.verification
        for owner, name, stand_in in (
                (candidate, 'context', lambda: copy.deepcopy(IDENTITY)), (candidate.put, 'gcloud', self.bucket.gcloud),
                (candidate.put, 'read_sha256', self.bucket.sha256), (candidate.publisher.manifests, 'gcloud', self.bucket.gcloud),
                (verification, 'download', self.bucket.download), (verification, 'read_manifest', self.bucket.manifest)):
            self.enterContext(patch.object(owner, name, stand_in))
        self.enterContext(patch.dict(os.environ, {'GCS_BUCKET': BUCKET}))

    def main(self):
        with contextlib.redirect_stdout(io.StringIO()) as said:
            try:
                check.main()
            finally:
                # It leaves nothing of its own in the bucket, whatever it found.
                self.assertEqual(self.bucket.versions, {})
        return said.getvalue()

    def test_it_passes_on_what_promotions_do(self):
        said = self.main()
        self.assertIn('PASS: a receipt that names another file is refused', said)
        self.assertIn('PASS: a receipt that says another built its installer is refused', said)
        self.assertIn('PASS: publish refuses another address than promote wrote', said)
        self.assertIn('PASS: the same promotion again changes nothing', said)
        self.assertIn('PASS: a promotion with other bytes is refused and changes nothing', said)
        self.assertIn('PASS: recent objects retained', said)

    def test_it_fails_when_a_promotion_writes_the_same_bytes_again(self):
        def put_always(source, destination, **_):
            self.bucket.gcloud('storage', 'cp', source, destination)
        with patch.object(candidate.put, 'put_once', put_always), self.assertRaisesRegex(AssertionError, 'same promotion'):
            self.main()

    def test_it_fails_when_a_receipt_may_name_another_file(self):
        with patch.object(candidate, 'check_sources'), self.assertRaisesRegex(AssertionError, 'another file'):
            self.main()

    def test_it_fails_when_a_receipt_may_say_another_built_its_installer(self):
        with patch.object(candidate.verification, 'check_installer_version'), self.assertRaisesRegex(AssertionError, 'another built'):
            self.main()

    def test_it_fails_when_publish_takes_another_address(self):
        with patch.object(candidate.publisher, 'require_address'), self.assertRaisesRegex(AssertionError, 'another address'):
            self.main()

    def test_it_fails_when_a_promotion_takes_other_bytes(self):
        put_once = candidate.put.put_once

        def put_and_never_refuse(*args, **options):
            with contextlib.suppress(candidate.put.Refused):
                put_once(*args, **options)
        with patch.object(candidate.put, 'put_once', put_and_never_refuse), self.assertRaisesRegex(AssertionError, 'other bytes'):
            self.main()


if __name__ == '__main__':
    unittest.main()

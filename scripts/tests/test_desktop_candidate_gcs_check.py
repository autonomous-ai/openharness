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
    """What the check asks of gcloud and curl, on a dict of gs:// addresses to (generation, bytes)."""

    def __init__(self):
        self.objects, self.generations = {}, itertools.count(1)

    def read(self, uri):
        name, _, generation = uri.partition('#')
        if name not in self.objects or generation not in ('', str(self.objects[name][0])):
            raise RuntimeError(f'{uri} not found: 404.')
        return self.objects[name][1]

    def write(self, uri, data, match):
        if match not in (None, str(self.objects.get(uri, (0,))[0])):
            raise RuntimeError('HTTPError 412: At least one of the pre-conditions you specified did not hold.')
        self.objects[uri] = (next(self.generations), data)

    def gcloud(self, *args, timeout=None):
        flags = dict(arg.partition('=')[::2] for arg in args if arg.startswith('--'))
        verb, *paths = [arg for arg in args[1:] if not arg.startswith('--')]
        if verb == 'cp':
            *sources, target = paths
            for source in sources:
                for name in fnmatch.filter(self.objects, source) if '*' in source else [source]:
                    data = self.read(name) if name.startswith('gs://') else Path(name).read_bytes()
                    path = target + name.rsplit('/', 1)[1] if target.endswith('/') else target
                    if path.startswith('gs://'):
                        self.write(path, data, flags.get('--if-generation-match'))
                    else:
                        Path(path).write_bytes(data)
            return ''
        if verb == 'rm':
            gone = [uri for uri, (generation, _) in self.objects.items()
                    if paths[0] in (uri, f'{uri}#{generation}') or ('--recursive' in flags and uri.startswith(paths[0]))]
            if not gone:
                raise RuntimeError('The following URLs matched no objects or files')
            for uri in gone:
                del self.objects[uri]
            return ''
        action, *paths = paths
        if action == 'describe':
            data = self.read(paths[0])
            described = dict(generation=str(self.objects[paths[0].partition('#')[0]][0]), size=str(len(data)))
            return described['generation'] if flags['--format'] == 'value(generation)' else json.dumps(described)
        if action == 'update':
            return ''
        if action == 'list':
            now = datetime.now(timezone.utc).isoformat()
            return json.dumps([dict(name=uri.removeprefix(f'gs://{BUCKET}/'), generation=str(generation), timeCreated=now)
                               for uri, (generation, _) in self.objects.items() if fnmatch.fnmatch(uri, paths[0])])
        raise AssertionError(f'unexpected gcloud call: {args}')

    def sha256(self, uri):
        return hashlib.sha256(self.read(uri)).hexdigest()

    def served(self, url):
        name, _, generation = url.replace('https://storage.googleapis.com/', 'gs://').partition('?generation=')
        return self.read(f'{name}#{generation}')

    def download(self, entry, timeout):
        data = self.served(entry['url'])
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
                self.assertEqual(self.bucket.objects, {})
        return said.getvalue()

    def test_it_passes_on_what_promotions_do(self):
        said = self.main()
        self.assertIn('PASS: the same promotion again changes nothing', said)
        self.assertIn('PASS: a promotion with other bytes is refused and changes nothing', said)
        self.assertIn('PASS: recent objects retained', said)

    def test_it_fails_when_a_promotion_writes_the_same_bytes_again(self):
        def put_always(source, destination, **_):
            self.bucket.gcloud('storage', 'cp', source, destination)
        with patch.object(candidate.put, 'put_once', put_always), self.assertRaisesRegex(AssertionError, 'same promotion'):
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

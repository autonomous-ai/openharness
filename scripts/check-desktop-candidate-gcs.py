#!/usr/bin/env python3
"""Exercise candidate sealing/promotion using one tiny run-owned GCS object per release artifact."""
import atexit
from datetime import datetime, timedelta, timezone
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import secrets
import shutil
import sys
import tempfile

# Python reads compiled files only from a new, empty folder, so what runs is the reviewed source (#5260).
sys.pycache_prefix = tempfile.mkdtemp()
sys.dont_write_bytecode = True
atexit.register(shutil.rmtree, sys.pycache_prefix, True)

spec = importlib.util.spec_from_file_location('candidate', Path(__file__).with_name('desktop-release-candidate.py'))
candidate = importlib.util.module_from_spec(spec)
spec.loader.exec_module(candidate)
spec = importlib.util.spec_from_file_location('desktop_publication_fixture',
                                              Path(__file__).with_name('desktop_publication_fixture.py'))
fixture = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fixture)
FixtureSigner, desktop_comment = fixture.FixtureSigner, fixture.desktop_comment


def main():
    identity = candidate.context()
    bucket = os.environ['GCS_BUCKET']
    candidate.check_bucket(bucket)
    run = f'{identity["run_id"]}-{identity["run_attempt"]}'
    prefix = f'harness/desktop-candidates/{run}-{secrets.token_hex(16)}'
    destination = f'harness/desktop/.candidate-check/{run}/artifacts'
    scratch = f'harness/desktop/.ci/{run}'
    version = '0.0.1'
    uri = f'gs://{bucket}/harness/desktop/.candidate-check/{run}/metadata.json'
    gcloud = candidate.gcloud
    try:
        with tempfile.TemporaryDirectory(prefix='candidate-gcs-check-') as folder:
            root = Path(folder)
            # A throwaway key signs the Linux fakes, and only this run's seal and verify trust it.
            signer = FixtureSigner(root / 'signer')
            entries = {}
            for key, filename in candidate.FILES.items():
                data = f'Candidate fixture {key}\n'.encode()
                file = root / filename
                file.write_bytes(data)
                entries[key] = dict(version=version, size=len(data), sha256=hashlib.sha256(data).hexdigest(),
                                    url=f'https://storage.googleapis.com/{bucket}/{prefix}/{filename}')
                if key in candidate.verification.SIGNED:
                    entries[key]['signature'] = signer.sign(data, desktop_comment(candidate.verification.SIGNED[key], version))
                if key == candidate.publisher.INSTALLER:
                    entries[key]['built'] = version
            gcloud('storage', 'cp', *[str(root / file) for file in candidate.FILES.values()],
                   f'gs://{bucket}/{prefix}/', '--if-generation-match=0')
            for name, keys in candidate.publisher.PARTS.items():
                (root / name).write_text(json.dumps({key: entries[key] for key in keys}))
            recorded = candidate.publisher.recorded_line(entries)
            receipt = candidate.seal(version, bucket, prefix, root, recorded, identity, public_key=signer.public_key)
            candidate.check_sources(receipt)
            candidate.promote(receipt, destination, scratch)
            print(f'PASS: seal {len(candidate.FILES)} source generations and promote their exact bytes', flush=True)
            promoted = root / 'promoted'
            promoted.mkdir()
            gcloud('storage', 'cp', f'gs://{bucket}/{scratch}/*.json', str(promoted) + '/')
            candidate.publisher.publish(uri, version, promoted, recorded, allow_initialize=True)
            checked = candidate.verification.verify(version, uri.replace('gs://', 'https://storage.googleapis.com/'),
                                                    public_key=signer.public_key)
            assert checked['status'] == 'passed', checked
            print(f'PASS: publish and verify all {len(candidate.FILES)} promoted fixture downloads', flush=True)
            destination_uris = [f'gs://{bucket}/{destination}/{filename}' for filename in candidate.FILES.values()]
            before = [candidate.describe(path)['generation'] for path in destination_uris]
            try:
                candidate.promote(receipt, destination, scratch)
            except RuntimeError as error:
                assert '412' in str(error) or 'GcsPreconditionFailedError' in str(error), error
            else:
                raise AssertionError('promotion overwrote an immutable destination')
            assert [candidate.describe(path)['generation'] for path in destination_uris] == before
            print('PASS: a second promotion fails the atomic destination precondition', flush=True)

            # Verify the actual SDK listing schema and generation-qualified delete
            # command, restricted to this run's disposable objects.
            listed = json.loads(gcloud('storage', 'objects', 'list', f'gs://{bucket}/{prefix}/**', '--raw', '--format=json'))
            now = datetime.now(timezone.utc)
            assert candidate.expired_objects(listed, now) == [], listed
            expired = candidate.expired_objects(listed, now + timedelta(days=8))
            assert len(expired) == len(candidate.FILES) and all(item.startswith(prefix + '/') for item in expired), listed
            gcloud('storage', 'rm', f'gs://{bucket}/{expired[0]}')
            print(f'PASS: recent objects retained; expiry recognizes all {len(candidate.FILES)} and deletes the selected generation', flush=True)
    finally:
        # No configurable product paths: all three prefixes are constructed from
        # this workflow's own run/attempt and random token above.
        errors = []
        for owned in (prefix, scratch, f'harness/desktop/.candidate-check/{run}'):
            try:
                gcloud('storage', 'rm', '--recursive', f'gs://{bucket}/{owned}/')
            except RuntimeError as error:
                # A failure before upload may leave a prefix empty. Continue
                # through every owned prefix even when one removal fails.
                if '404' not in str(error) and 'matched no objects' not in str(error):
                    errors.append(str(error))
        if errors:
            raise RuntimeError('fixture cleanup failed: ' + '; '.join(errors))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())

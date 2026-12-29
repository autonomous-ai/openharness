"""Candidate identity, artifact promotion and bounded discovery contracts."""
import contextlib
import copy
from datetime import datetime, timedelta, timezone
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import tempfile
import subprocess
import re
import unittest
from unittest.mock import patch
import zipfile
import zlib

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('desktop_publication_fixture',
                                              ROOT / 'scripts/desktop_publication_fixture.py')
fixture = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fixture)
spec = importlib.util.spec_from_file_location('candidate', ROOT / 'scripts/desktop-release-candidate.py')
candidate = importlib.util.module_from_spec(spec)
spec.loader.exec_module(candidate)

REPOSITORY = 'owner/project'
BUCKET = 'fixture-bucket'
SHA = 'a' * 40
TREE = 'b' * 40
PREFIX = 'harness/desktop-candidates/123-1-' + 'c' * 32
VERSION = '1.2.55'
NOW = datetime.now(timezone.utc)
LINUX = ('tim-linux-x64', 'tim-linux-arm64')
INSTALLER = 'tim-windows-installer'


def payload(key, built=VERSION):
    """The file of key, as the receipt's sums and signatures name it."""
    return fixture.program(built) if key == INSTALLER else key.encode()


def downloads(seen, files):
    """A stand-in for the network alone: the bytes files gives for each entry."""
    def download(entry, timeout, kept=None):
        seen.append(entry['url'])
        data = files(entry)
        if kept is not None:
            kept.extend(data)
        return len(data), hashlib.sha256(data), hashlib.blake2b(data)
    return download


def setUpModule():
    # One throwaway key for the module: make_receipt runs in most tests, and signing is two OpenSSL calls.
    global SIGNER, SIGNATURES
    folder = tempfile.TemporaryDirectory()
    unittest.addModuleCleanup(folder.cleanup)
    SIGNER = fixture.FixtureSigner(folder.name)
    SIGNATURES = {key: SIGNER.sign(key.encode(), fixture.desktop_comment(candidate.FILES[key], VERSION)) for key in LINUX}


def tree_entry(path, number, kind='tree'):
    # number's digits, repeated into the 40-character object id.
    return dict(path=path, sha=(str(number) * 40)[:40], type=kind, mode='040000' if kind == 'tree' else '100644')


TREES = {
    TREE: dict(sha=TREE, truncated=False, tree=[tree_entry('desktop', 1), tree_entry('scripts', 2),
        tree_entry('.github', 3), tree_entry('mobile', 4), tree_entry('installer', 9), tree_entry('pty', 'd'),
        tree_entry('term', 'e'), tree_entry('tui', 'f'), tree_entry('device-app', 10), tree_entry('cli', 15)]),
    '15' * 20: dict(sha='15' * 20, truncated=False, tree=[tree_entry('scripts', 16)]),
    '16' * 20: dict(sha='16' * 20, truncated=False, tree=[tree_entry('lib', 17)]),
    '17' * 20: dict(sha='17' * 20, truncated=False, tree=[tree_entry('gcs.sh', 18, 'blob')]),
    'f' * 40: dict(sha='f' * 40, truncated=False, tree=[tree_entry('vendor', 0), tree_entry('src', 'c')]),
    '3' * 40: dict(sha='3' * 40, truncated=False, tree=[tree_entry('actions', 5), tree_entry('workflows', 6)]),
    '6' * 40: dict(sha='6' * 40, truncated=False, tree=[tree_entry('release-desktop.yml', 7, 'blob')]),
    '4' * 40: dict(sha='4' * 40, truncated=False, tree=[tree_entry('pubspec.lock', 8, 'blob')]),
    '10' * 20: dict(sha='10' * 20, truncated=False, tree=[tree_entry('scripts', 11), tree_entry('src-tauri', 12)]),
    '11' * 20: dict(sha='11' * 20, truncated=False, tree=[tree_entry('release-setup.sh', 13, 'blob')]),
    '12' * 20: dict(sha='12' * 20, truncated=False, tree=[tree_entry('tauri.conf.json', 14, 'blob')]),
}
INPUTS = candidate.build_inputs(TREE, lambda sha: TREES[sha])


def make_receipt(built=VERSION):
    entries = {}
    for index, (key, filename) in enumerate(candidate.FILES.items(), 1):
        data = payload(key, built)
        entries[key] = dict(version=VERSION, size=len(data), sha256=hashlib.sha256(data).hexdigest(),
                            generation=str(index), url=f'https://storage.googleapis.com/{BUCKET}/{PREFIX}/{filename}?generation={index}')
        if key in SIGNATURES:
            entries[key]['signature'] = SIGNATURES[key]
        if key == INSTALLER:
            entries[key]['built'] = built
    return dict(schema=2, status='passed', version=VERSION, bucket=BUCKET, prefix=PREFIX, repository=REPOSITORY,
                run_id=123, run_attempt=1, source_sha=SHA, source_tree=TREE, build_inputs=copy.deepcopy(INPUTS),
                created_at=(NOW - timedelta(seconds=10)).isoformat(), artifacts=entries)


def recorded(entries):
    """Each file's name and sha256 as the jobs hand them on: a dot after each character of a sum."""
    return ' '.join(f'{candidate.FILES[key]}=' + ''.join(f'{character}.' for character in entry['sha256'])
                    for key, entry in entries.items())


def make_run():
    return dict(id=123, run_attempt=1, head_sha=SHA, path=candidate.WORKFLOW, event='workflow_dispatch',
                repository=dict(full_name=REPOSITORY), display_title=f'Desktop candidate {VERSION}',
                status='completed', conclusion='success', created_at=(NOW - timedelta(minutes=1)).isoformat())


def archive_receipt(receipt):
    archive = io.BytesIO()
    with zipfile.ZipFile(archive, 'w') as bundle:
        bundle.writestr('desktop-release-candidate.json', json.dumps(receipt))
    data = archive.getvalue()
    artifact = dict(id=99, name='desktop-release-candidate-1', expired=False, size_in_bytes=len(data),
                    workflow_run=dict(id=123, head_sha=SHA), digest='sha256:' + hashlib.sha256(data).hexdigest())
    return artifact, data


def make_jobs():
    return [dict(name=name, id=index, run_id=123, run_attempt=1, head_sha=SHA, status='completed', conclusion='success',
                 steps=[dict(conclusion='success')]) for index, name in enumerate(
                     ['version', 'preflight', 'build-macos', 'sign-macos', 'upload-macos', 'build-linux (ubuntu-22.04, x64)',
                      'build-linux (ubuntu-22.04-arm, arm64)', 'sign-linux', 'upload-linux',
                      'build-windows (windows-latest, x64)',
                      'build-windows (windows-11-arm, arm64)', 'upload-windows', 'candidate', 'cleanup',
                      'windows-installer'])]


def live_manifest(receipt, **change):
    """The live manifest at 1.2.54, its installer the receipt's, changed: None takes a field out."""
    entry = dict({field: receipt['artifacts'][INSTALLER][field] for field in ('size', 'sha256')}, version='1.2.54', **change)
    return {INSTALLER: {field: value for field, value in entry.items() if value is not None}}


class FakeGithub:
    repository = REPOSITORY

    def __init__(self):
        self.run = make_run()
        self.receipt = make_receipt()
        self.artifact, self.archive = archive_receipt(self.receipt)
        self.tree = TREE
        self.trees = copy.deepcopy(TREES)
        self.jobs = make_jobs()
        self.calls = []
        self.run_reads = 0

    def api(self, path):
        self.calls.append(path)
        if path.startswith('actions/workflows/'):
            return dict(workflow_runs=[copy.deepcopy(self.run)])
        if path.startswith('git/commits/'):
            return dict(tree=dict(sha=self.tree))
        if path.startswith('git/trees/'):
            return copy.deepcopy(self.trees[path.rsplit('/', 1)[1]])
        if '/artifacts?' in path:
            return dict(artifacts=[copy.deepcopy(self.artifact)])
        if '/jobs?' in path:
            return dict(total_count=len(self.jobs), jobs=copy.deepcopy(self.jobs))
        if path == 'actions/runs/123':
            self.run_reads += 1
            return copy.deepcopy(self.run)
        raise AssertionError(path)

    def command(self, *args, binary=False):
        assert args == ('api', f'repos/{REPOSITORY}/actions/artifacts/99/zip') and binary
        return self.archive


class CandidateIdentityTests(unittest.TestCase):
    def read(self, receipt=None, artifact_change=None, **overrides):
        receipt = receipt or make_receipt()
        artifact, archive = archive_receipt(receipt)
        if artifact_change:
            artifact_change(artifact)
        args = dict(run=make_run(), repository=REPOSITORY, version=VERSION, tree=TREE, inputs=INPUTS, bucket=BUCKET, now=NOW)
        args.update(overrides)
        return candidate.read_receipt(artifact, archive, **args)

    def test_clean_squash_with_identical_tree_keeps_artifacts(self):
        receipt = self.read()
        self.assertEqual(receipt['source_sha'], SHA)
        self.assertEqual(receipt['source_tree'], TREE)
        # The producer commit/full tree remain authenticated; build inputs match.
        client = FakeGithub()
        self.assertEqual(candidate.find_candidate(client, VERSION, INPUTS, BUCKET, 456), receipt)

    def test_unrelated_release_tree_can_reuse_but_cannot_relabel_the_producer(self):
        client = FakeGithub()
        release_tree = 'd' * 40
        client.trees[release_tree] = copy.deepcopy(client.trees[TREE])
        client.trees[release_tree]['sha'] = release_tree
        client.trees[release_tree]['tree'].append(tree_entry('website', 9))
        release_inputs = candidate.build_inputs(release_tree, lambda sha: client.trees[sha])
        receipt = candidate.find_candidate(client, VERSION, release_inputs, BUCKET, 456)
        self.assertEqual(receipt['source_tree'], TREE)
        self.assertEqual(receipt['source_sha'], SHA)
        receipt['source_tree'] = release_tree
        with self.assertRaisesRegex(ValueError, 'source/version/run'):
            self.read(receipt)

    def test_source_version_and_repository_changes_cannot_reuse(self):
        for field, value in [('tree', 'd' * 40), ('version', '1.2.56'), ('repository', 'other/project'), ('bucket', 'other-bucket')]:
            with self.subTest(field=field), self.assertRaises(ValueError):
                self.read(**{field: value})

    def test_receipt_requires_every_verified_object_with_exact_paths(self):
        mutations = [
            lambda r: r.update(status='failed'), lambda r: r.update(schema=1),
            lambda r: r.update(run_attempt=2), lambda r: r.update(source_sha='e' * 40),
            lambda r: r.pop('build_inputs'), lambda r: r['build_inputs'].pop('desktop'),
            lambda r: r['build_inputs']['desktop'].update(sha='e' * 40),
            lambda r: r.update(prefix=PREFIX.replace('/123-', '/124-')),
            lambda r: r['artifacts'].pop('tim-linux-arm64'),
            lambda r: r['artifacts'].update(extra=r['artifacts']['tim-macos']),
            # An old key, as a candidate for the bridge release held: the frozen keys never move again.
            lambda r: r['artifacts'].update({'desktop-macos': dict(r['artifacts']['tim-macos'])}),
            lambda r: r['artifacts']['tim-macos'].update(size=True),
            lambda r: r['artifacts']['tim-macos'].update(sha256='bad'),
            lambda r: r['artifacts']['tim-macos'].update(generation='0'),
            lambda r: r['artifacts']['tim-macos'].update(url='https://example.com/other.zip'),
            lambda r: r['artifacts']['tim-macos'].update(url=r['artifacts']['tim-macos']['url'].split('?')[0]),
            lambda r: r.update(created_at=(NOW + timedelta(seconds=1)).isoformat()),
            lambda r: r.update(created_at=(NOW - timedelta(days=8)).isoformat()),
        ]
        for index, change in enumerate(mutations):
            with self.subTest(index=index), self.assertRaises(ValueError):
                receipt = make_receipt()
                change(receipt)
                self.read(receipt)

    def test_files_are_tims_nine_packages_alone(self):
        self.assertEqual(candidate.FILES, {
            'tim-macos': 'Tim-macos.zip', 'tim-macos-dmg': 'Tim-macos.dmg', 'tim-macos-arm64': 'Tim-macos-arm64.zip',
            'tim-macos-arm64-dmg': 'Tim-macos-arm64.dmg', 'tim-linux-x64': 'Tim-linux-x64.AppImage',
            'tim-linux-arm64': 'Tim-linux-arm64.AppImage', 'tim-windows-x64': 'Tim-windows-x64.zip',
            'tim-windows-arm64': 'Tim-windows-arm64.zip', 'tim-windows-installer': 'Tim-install.exe',
        })
        self.assertEqual({key: name for key, name in candidate.FILES.items() if key in candidate.verification.SIGNED},
                         candidate.verification.SIGNED)

    def test_the_bridge_flag_is_gone(self):
        with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit) as raised:
            candidate.main(['reuse', '--version', VERSION, '--bucket', BUCKET, '--bridge'])
        self.assertEqual(raised.exception.code, 2)

    def test_incomplete_or_forged_input_tree_response_cannot_reuse(self):
        for change in ['truncated', 'missing-root', 'wrong-sha', 'duplicate', 'symlink', 'bad-child-sha']:
            with self.subTest(change=change), self.assertRaises(ValueError):
                client = FakeGithub()
                data = client.trees[TREE]
                if change == 'truncated': data['truncated'] = True
                if change == 'missing-root': data['tree'].pop(0)
                if change == 'wrong-sha': data['sha'] = 'e' * 40
                if change == 'duplicate': data['tree'].append(copy.deepcopy(data['tree'][0]))
                if change == 'symlink': data['tree'][0].update(mode='120000', type='blob')
                if change == 'bad-child-sha': data['tree'][2]['sha'] = '../other/ref'
                candidate.find_candidate(client, VERSION, INPUTS, BUCKET, 456)

    def test_tree_lookup_is_nonrecursive_and_reads_shared_parents_once(self):
        client = FakeGithub()
        candidate.find_candidate(client, VERSION, INPUTS, BUCKET, 456)
        paths = [path for path in client.calls if path.startswith('git/trees/')]
        # The root, then each folder on a build input's path once: cli/scripts/lib holds the macOS upload's gcs.sh.
        self.assertEqual(len(paths), 11)
        self.assertEqual(len(paths), len(set(paths)))
        self.assertTrue(all('?' not in path for path in paths))

    def test_github_artifact_provenance_and_digest_are_required(self):
        for field, value in [('name', 'unrelated'), ('expired', True), ('digest', 'sha256:' + 'f' * 64),
                             ('workflow_run', dict(id=456, head_sha=SHA)), ('workflow_run', dict(id=123, head_sha='f' * 40))]:
            with self.subTest(field=field), self.assertRaises(ValueError):
                self.read(artifact_change=lambda a: a.update({field: value}))

    def test_no_candidate_for_failed_incomplete_changed_or_old_build(self):
        for change in ['failed', 'different-inputs', 'different-version', 'old']:
            with self.subTest(change=change):
                client = FakeGithub()
                if change == 'failed': client.run['conclusion'] = 'failure'
                if change == 'different-inputs': client.trees[TREE]['tree'][0]['sha'] = 'd' * 40
                if change == 'different-version': client.run['display_title'] = 'Desktop candidate 1.2.56'
                if change == 'old': client.run['created_at'] = (NOW - timedelta(days=8)).isoformat()
                with patch.object(candidate.time, 'sleep') as sleep:
                    self.assertIsNone(candidate.find_candidate(client, VERSION, INPUTS, BUCKET, 456, wait_seconds=0))
                    sleep.assert_not_called()

    def test_builds_and_verification_cannot_be_missing_skipped_or_failed(self):
        for change in ['missing', 'skipped', 'failed-step', 'wrong-source']:
            with self.subTest(change=change), self.assertRaises(ValueError):
                client = FakeGithub()
                if change == 'missing': client.jobs.pop()
                if change == 'skipped': client.jobs[2]['conclusion'] = 'skipped'
                if change == 'failed-step': client.jobs[2]['steps'][0]['conclusion'] = 'failure'
                if change == 'wrong-source': client.jobs[2]['head_sha'] = 'f' * 40
                candidate.find_candidate(client, VERSION, INPUTS, BUCKET, 456)

    # A candidate prepared while signing was off would otherwise publish unsigned Windows files once it is on.
    def test_unsigned_windows_candidate_cannot_reuse_once_signing_is_required(self):
        jobs = make_jobs()
        candidate.check_jobs(make_run(), jobs)
        for skipped in [False, True]:
            with self.subTest(skipped=skipped):
                signed = jobs + [dict(jobs[0], name='sign-windows', conclusion='skipped' if skipped else 'success')]
                if skipped:
                    with self.assertRaises(ValueError):
                        candidate.check_jobs(make_run(), signed, windows_signing=True)
                else:
                    candidate.check_jobs(make_run(), signed, windows_signing=True)
        with self.assertRaises(ValueError):
            candidate.check_jobs(make_run(), jobs, windows_signing=True)

    # A candidate without the job that signs or uploads a platform's files has no signed build of it.
    def test_unsigned_macos_or_linux_candidate_cannot_reuse(self):
        jobs = make_jobs()
        candidate.check_jobs(make_run(), jobs)
        for name in ['sign-macos', 'upload-macos', 'sign-linux', 'upload-linux']:
            for change in ['missing', 'skipped']:
                with self.subTest(job=name, change=change), self.assertRaises(ValueError):
                    if change == 'missing':
                        changed = [job for job in jobs if job['name'] != name]
                    else:
                        changed = [dict(job, conclusion='skipped') if job['name'] == name else job for job in jobs]
                    candidate.check_jobs(make_run(), changed)

    def test_a_candidate_without_the_installers_choice_cannot_reuse(self):
        jobs = make_jobs()
        for change in ['missing', 'skipped']:
            with self.subTest(change=change), self.assertRaises(ValueError):
                if change == 'missing':
                    changed = [job for job in jobs if job['name'] != 'windows-installer']
                else:
                    changed = [dict(job, conclusion='skipped') if job['name'] == 'windows-installer' else job for job in jobs]
                candidate.check_jobs(make_run(), changed)

    def test_wait_follows_one_live_run_without_starting_another(self):
        client = FakeGithub()
        client.run.update(status='in_progress', conclusion=None)
        def finish(seconds):
            client.run.update(status='completed', conclusion='success')
        with patch.object(candidate.time, 'sleep', side_effect=finish) as sleep:
            result = candidate.find_candidate(client, VERSION, INPUTS, BUCKET, 456)
        self.assertEqual(result['run_id'], 123)
        self.assertEqual(sleep.call_count, 1)
        self.assertTrue(all(path.startswith(('actions/', 'git/')) for path in client.calls))

    def test_an_old_in_progress_run_does_not_get_another_wait_budget(self):
        client = FakeGithub()
        client.run.update(status='in_progress', conclusion=None,
                          created_at=(NOW - timedelta(seconds=candidate.MAX_AGE_SECONDS + 1)).isoformat())
        with patch.object(candidate.time, 'sleep') as sleep:
            with self.assertRaisesRegex(candidate.CandidatePendingError, 'actions/runs/123'):
                candidate.find_candidate(client, VERSION, INPUTS, BUCKET, 456)
        sleep.assert_not_called()

    def test_pending_deadline_stops_release_without_dispatching_a_replacement(self):
        client = FakeGithub()
        client.run.update(status='queued', conclusion=None)
        with patch.object(candidate.time, 'sleep') as sleep:
            with self.assertRaises(candidate.CandidatePendingError):
                candidate.find_candidate(client, VERSION, INPUTS, BUCKET, 456, wait_seconds=0)
        sleep.assert_not_called()
        receipt = make_receipt()
        identity = {key: receipt[key] for key in ['repository', 'run_id', 'run_attempt', 'source_sha', 'source_tree', 'build_inputs']}
        with patch.object(candidate, 'context', return_value=identity), \
                patch.object(candidate, 'find_candidate', side_effect=candidate.CandidatePendingError('still live')), \
                patch.object(candidate, 'output') as output, patch.object(candidate, 'promote') as promote:
            with self.assertRaises(candidate.CandidatePendingError):
                candidate.main(['reuse', '--version', VERSION, '--bucket', BUCKET])
            output.assert_not_called()
            promote.assert_not_called()

    def test_rerun_during_collection_cannot_reuse_an_old_receipt(self):
        client = FakeGithub()
        original = client.api
        def api(path):
            data = original(path)
            if path == 'actions/runs/123' and client.run_reads == 2:
                data['run_attempt'] = 2
            return data
        client.api = api
        with self.assertRaisesRegex(ValueError, 'changed while collecting'):
            candidate.find_candidate(client, VERSION, INPUTS, BUCKET, 456)

    def test_failed_observation_of_a_live_build_never_triggers_another_build(self):
        for answer in (RuntimeError('temporary GitHub outage'), ['an answer of another shape']):
            client = FakeGithub()
            client.run.update(status='in_progress', conclusion=None)
            original = client.api
            def api(path):
                if path == 'actions/runs/123' and client.run_reads:
                    if isinstance(answer, Exception):
                        raise answer
                    return answer
                return original(path)
            client.api = api
            with self.subTest(answer=answer), patch.object(candidate.time, 'sleep'):
                with self.assertRaisesRegex(candidate.CandidatePendingError, 'Cannot confirm'):
                    candidate.find_candidate(client, VERSION, INPUTS, BUCKET, 456)

    def test_other_workflow_or_repository_cannot_produce_a_candidate(self):
        for field, value in [('path', '.github/workflows/desktop-internal-build.yml'), ('event', 'pull_request'),
                             ('repository', dict(full_name='untrusted/fork'))]:
            with self.subTest(field=field), self.assertRaises(ValueError):
                client = FakeGithub()
                client.run[field] = value
                candidate.find_candidate(client, VERSION, INPUTS, BUCKET, 456)

    def test_copy_failure_is_fatal_and_never_becomes_a_fresh_build(self):
        receipt = make_receipt()
        identity = {key: receipt[key] for key in ['repository', 'run_id', 'run_attempt', 'source_sha', 'source_tree', 'build_inputs']}
        with patch.object(candidate, 'context', return_value=identity), \
                patch.object(candidate, 'find_candidate', return_value=receipt), \
                patch.object(candidate, 'check_sources'), \
                patch.object(candidate.publisher, 'read_live', return_value=(live_manifest(receipt), 7)), \
                patch.object(candidate, 'output') as output, \
                patch.object(candidate, 'promote', side_effect=RuntimeError('partial immutable copy')):
            with self.assertRaisesRegex(RuntimeError, 'partial immutable copy'):
                candidate.main(['reuse', '--version', VERSION, '--bucket', BUCKET])
            output.assert_not_called()

    def test_lookup_failure_falls_back_but_disposable_check_requires_reuse(self):
        receipt = make_receipt()
        identity = {key: receipt[key] for key in ['repository', 'run_id', 'run_attempt', 'source_sha', 'source_tree', 'build_inputs']}
        with patch.object(candidate, 'context', return_value=identity), \
                patch.object(candidate, 'find_candidate', side_effect=RuntimeError('API unavailable')), \
                patch.object(candidate, 'output') as output, patch.object(candidate, 'promote') as promote:
            self.assertEqual(candidate.main(['reuse', '--version', VERSION, '--bucket', BUCKET]), 0)
            output.assert_called_with('reused', 'false')
            with self.assertRaisesRegex(ValueError, 'requires a matching'):
                candidate.main(['reuse', '--version', VERSION, '--bucket', BUCKET, '--require-candidate'])
            promote.assert_not_called()


    # A candidate waits up to seven days: by then another release may have put out another Tim-install.exe, and the one
    # the candidate kept is an older one of ours (#6348).
    def reuse(self, receipt, live):
        """Whether the release reuses the receipt over the live manifest; the manifests it asked for."""
        identity = {key: receipt[key] for key in ['repository', 'run_id', 'run_attempt', 'source_sha', 'source_tree', 'build_inputs']}
        with tempfile.TemporaryDirectory() as folder, contextlib.chdir(folder), \
                patch.object(candidate, 'context', return_value=identity), \
                patch.object(candidate, 'find_candidate', return_value=receipt), \
                patch.object(candidate, 'check_sources'), patch.object(candidate, 'promote') as promote, \
                patch.object(candidate.publisher, 'read_live', side_effect=live) as read, \
                patch.object(candidate, 'output') as output, contextlib.redirect_stdout(io.StringIO()), \
                patch.dict(os.environ, GITHUB_STEP_SUMMARY=''):
            self.assertEqual(candidate.main(['reuse', '--version', VERSION, '--bucket', BUCKET]), 0)
        self.outputs = [call.args for call in output.call_args_list]
        reused = ('reused', 'true') in self.outputs
        self.assertEqual(promote.called, reused)
        return reused, [call.args for call in read.call_args_list]

    def test_a_kept_installer_is_reused_only_while_it_is_the_live_one(self):
        receipt = make_receipt()
        receipt['artifacts'][INSTALLER]['built'] = '1.2.50'
        for case, change, expected in (
                ('the live one', dict(built='1.2.50'), True),
                ('another release made a new one', dict(built='1.2.54', sha256='4' * 64, size=7), False),
                ('the same built, other bytes', dict(built='1.2.50', sha256='4' * 64), False),
                ('built by another release', dict(built='1.2.54'), False),
                ('a live entry built by its own version', dict(built=None), False)):
            with self.subTest(case=case):
                reused, read = self.reuse(receipt, [(live_manifest(receipt, **change), 7)])
                self.assertEqual(reused, expected)
                # Always the live manifest: a disposable promotion check's own is empty.
                self.assertEqual(read, [(f'gs://{BUCKET}/harness/desktop/metadata.json',)])
        receipt['artifacts'][INSTALLER]['built'] = '1.2.54'
        self.assertTrue(self.reuse(receipt, [(live_manifest(receipt), 7)])[0])
        self.assertFalse(self.reuse(receipt, [({}, 7)])[0])

    def test_a_new_installer_is_reused_over_any_live_one(self):
        receipt = make_receipt()
        self.assertTrue(self.reuse(receipt, [(live_manifest(receipt, sha256='4' * 64, built='1.2.50'), 7)])[0])

    # No build job runs for a reused candidate: publish compares the promoted parts with the receipt's sums (#6365).
    def test_reuse_hands_on_the_sums_its_receipt_names(self):
        receipt = make_receipt()
        self.assertTrue(self.reuse(receipt, [(live_manifest(receipt), 7)])[0])
        self.assertEqual(dict(self.outputs).get('recorded'), recorded(receipt['artifacts']))
        self.assertFalse(self.reuse(receipt, RuntimeError('HTTPError 403'))[0])
        self.assertNotIn('recorded', dict(self.outputs))

    def test_a_live_manifest_that_cannot_be_read_means_a_fresh_build(self):
        for error in (RuntimeError('HTTPError 403'), ValueError('does not exist'), OSError('no gcloud'),
                      subprocess.TimeoutExpired('gcloud', 90)):
            with self.subTest(error=error):
                self.assertFalse(self.reuse(make_receipt(), error)[0])

    def test_a_candidate_that_does_not_say_who_built_its_installer_is_not_reused(self):
        receipt = make_receipt()
        del receipt['artifacts'][INSTALLER]['built']
        self.assertFalse(self.reuse(receipt, [(live_manifest(receipt), 7)])[0])


    def test_a_candidate_whose_files_are_not_its_receipts_is_built_again(self):
        receipt = make_receipt()
        identity = {key: receipt[key] for key in ['repository', 'run_id', 'run_attempt', 'source_sha', 'source_tree', 'build_inputs']}
        download = downloads([], lambda entry: b'another file')
        with patch.object(candidate, 'context', return_value=identity), \
                patch.object(candidate, 'find_candidate', return_value=receipt), \
                patch.object(candidate.verification, 'download', side_effect=download), \
                patch.object(candidate, 'gcloud') as gcloud, patch.object(candidate.put, 'put_once') as put_once, \
                patch.object(candidate, 'output') as output, contextlib.redirect_stdout(io.StringIO()) as said:
            self.assertEqual(candidate.main(['reuse', '--version', VERSION, '--bucket', BUCKET]), 0)
            with self.assertRaisesRegex(ValueError, 'requires a matching'):
                candidate.main(['reuse', '--version', VERSION, '--bucket', BUCKET, '--require-candidate'])
        self.assertEqual({call.args for call in output.call_args_list}, {('reused', 'false')})
        # Seen on the run's page, not only in a green job's log.
        self.assertIn("\n::warning::Candidate unavailable; use a fresh build: the candidate's files could not be matched "
                      "with its receipt, see each file above\n", said.getvalue())
        put_once.assert_not_called()
        gcloud.assert_not_called()

    def test_whatever_is_wrong_with_a_candidate_a_fresh_build_follows(self):
        identity = {key: make_receipt()[key] for key in ['repository', 'run_id', 'run_attempt', 'source_sha', 'source_tree', 'build_inputs']}
        for error in (AttributeError('no text'), zlib.error('damaged'), IndexError('empty'), ValueError('two\n::error::lines')):
            with self.subTest(error=error), patch.object(candidate, 'context', return_value=identity), \
                    patch.object(candidate, 'find_candidate', side_effect=error), patch.object(candidate, 'promote') as promote, \
                    patch.object(candidate, 'output') as output, contextlib.redirect_stdout(io.StringIO()) as said:
                self.assertEqual(candidate.main(['reuse', '--version', VERSION, '--bucket', BUCKET]), 0)
                output.assert_called_once_with('reused', 'false')
                promote.assert_not_called()
                self.assertEqual(said.getvalue(), f"::warning::Candidate unavailable; use a fresh build: {' '.join(str(error).split())}\n")


class BuildInputTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.git('init', '-q')
        self.files = {
            'desktop/lib/main.dart': 'application', 'desktop/assets/icon.png': 'asset',
            'desktop/pubspec.lock': 'dependencies', 'desktop/third_party/xterm/lib/terminal.dart': 'vendor',
            'desktop/macos/Runner/native.swift': 'native', 'desktop/scripts/upload-desktop.sh': 'package',
            'scripts/validate-change.py': 'shared helper',
            '.github/actions/desktop-flutter/action.yml': 'setup',
            candidate.WORKFLOW: 'toolchain and build flags',
            'mobile/pubspec.lock': 'shared cache identity', '.gitattributes': '*.png binary\n',
            '.gitignore': 'build/\n', 'cli/main.ts': 'CLI', 'devices/firmware.c': 'firmware',
            'docs/guide.md': 'documentation',
            'installer/src/main.rs': 'Windows installer', 'pty/src/bin/desktop-launcher.rs': 'Windows launcher',
            'term/src/lib.rs': 'launcher dependency', 'tui/vendor/vte/src/lib.rs': 'patched dependency',
            'tui/src/main.rs': 'terminal interface',
            'device-app/scripts/release-setup.sh': 'pinned Linux signer',
            'device-app/src-tauri/tauri.conf.json': 'pinned update key',
            'cli/scripts/lib/gcs.sh': "the macOS upload's hash",
        }
        for path, content in self.files.items():
            file = self.root / path
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_text(content)
        self.commit()
        self.original = self.inputs()
        self.original_tree = self.git('rev-parse', 'HEAD^{tree}')

    def git(self, *args):
        return subprocess.check_output(['git', '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test',
            '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', *args],
            cwd=self.root, text=True, stderr=subprocess.STDOUT, timeout=10).strip()

    def commit(self):
        self.git('add', '-A')
        self.git('commit', '-qm', 'fixture')

    def inputs(self):
        return candidate.build_inputs(self.git('rev-parse', 'HEAD^{tree}'),
                                      lambda sha: candidate.local_tree(sha, cwd=self.root))

    def test_unrelated_components_change_the_tree_without_invalidating_inputs(self):
        for path in ['cli/main.ts', 'devices/firmware.c', 'docs/guide.md', 'tui/src/main.rs']:
            (self.root / path).write_text('unrelated new behavior')
        self.commit()
        self.assertNotEqual(self.git('rev-parse', 'HEAD^{tree}'), self.original_tree)
        self.assertEqual(self.inputs(), self.original)

    def test_every_source_dependency_toolchain_and_packaging_scope_invalidates(self):
        for path in self.files:
            if path.startswith(('cli/main.ts', 'devices/', 'docs/', 'tui/src/')):
                continue
            with self.subTest(path=path):
                before = self.inputs()
                (self.root / path).write_text('changed input')
                self.commit()
                self.assertNotEqual(self.inputs(), before)

    def test_additions_deletions_executable_modes_and_optional_files_invalidate(self):
        edits = [
            lambda: (self.root / 'desktop/lib/new.dart').write_text('new source'),
            lambda: (self.root / 'desktop/assets/icon.png').unlink(),
            lambda: (self.root / 'scripts/validate-change.py').chmod(0o755),
            lambda: (self.root / '.gitmodules').write_text('new submodule settings'),
            lambda: (self.root / 'mobile/pubspec.lock').unlink(),
            lambda: (self.root / '.gitattributes').unlink(),
        ]
        for index, edit in enumerate(edits):
            with self.subTest(index=index):
                before = self.inputs()
                edit()
                self.commit()
                self.assertNotEqual(self.inputs(), before)

    def test_sparse_checkout_preserves_identity_without_materializing_other_components(self):
        self.git('sparse-checkout', 'set', '--no-cone', '/scripts/validate-change.py')
        self.assertFalse((self.root / 'desktop').exists())
        self.assertEqual(self.inputs(), self.original)
        self.assertEqual(self.git('status', '--porcelain'), '')

    # GitHub names a matrix job "<job> (<every matrix value, in order>)" unless the job sets `name:`. A restated
    # name that GitHub never gives makes check_jobs refuse every candidate, so this reads the names from the workflow.
    def test_required_matrix_jobs_are_named_as_github_names_them(self):
        workflow = (ROOT / '.github/workflows/release-desktop.yml').read_text()
        names = ['version', 'preflight', 'build-macos', 'sign-macos', 'upload-macos', 'sign-linux', 'upload-linux',
                 'upload-windows', 'candidate', 'cleanup', 'windows-installer']
        for job in ['build-linux', 'build-windows']:
            body = re.search(rf'^  {job}:\n(.*?)(?=^  [\w-]+:|\Z)', workflow, re.M | re.S)[1]
            template = re.search(r'^    name: (.+)$', body, re.M)
            for row in re.findall(r'^\s+- \{ (.+) \}$', body, re.M):
                matrix = dict(pair.split(': ', 1) for pair in row.split(', '))
                if template:
                    names.append(re.sub(r'\$\{\{ matrix\.(\w+) \}\}', lambda m: matrix[m[1]], template[1]))
                else:
                    names.append(f'{job} ({", ".join(matrix.values())})')
        self.assertEqual(sum(name.startswith('build-windows (') for name in names), 2)
        jobs = [dict(name=name, run_id=123, run_attempt=1, head_sha=SHA, status='completed', conclusion='success', steps=[])
                for name in names]
        candidate.check_jobs(make_run(), jobs)

    def test_native_checkout_inputs_are_all_covered_by_the_reuse_contract(self):
        for filename, jobs in [('release-desktop.yml', ['build-macos', 'sign-macos', 'upload-macos', 'build-linux',
                                                        'build-windows', 'sign-linux', 'upload-linux',
                                                        'windows-installer']),
                               ('desktop-internal-build.yml', ['build-macos'])]:
            workflow = (ROOT / '.github/workflows' / filename).read_text()
            for job in jobs:
                with self.subTest(workflow=filename, job=job):
                    body = re.search(rf'^  {job}:\n(.*?)(?=^  [\w-]+:|\Z)', workflow, re.M | re.S)
                    self.assertIsNotNone(body, f'{filename} has no {job} job')
                    checkout = re.search(r'^          sparse-checkout: \|\n((?:            .+\n)+)', body[1], re.M)
                    self.assertIsNotNone(checkout, 'native checkout must declare its complete inputs')
                    for pattern in checkout[1].splitlines():
                        path = pattern.strip().strip('/')
                        self.assertRegex(path, r'^[A-Za-z0-9_./-]+$')
                        self.assertTrue(any(path == scope or (kind == 'tree' and path.startswith(scope + '/'))
                                            for scope, kind in candidate.BUILD_INPUTS.items()),
                                        f'{path} is checked out but absent from the candidate input contract')


class CandidatePromotionTests(unittest.TestCase):
    def test_copies_pinned_bytes_and_preserves_canonical_manifest_contract(self):
        receipt = make_receipt()
        receipt['artifacts'][INSTALLER]['built'] = '1.2.50'
        objects = {candidate.source_uri(receipt, key): payload(key) for key in receipt['artifacts']}
        # A different current object cannot change which generation is copied.
        objects.update({uri.split('#')[0]: b'changed after verification' for uri in list(objects)})
        calls = []
        def gcloud(*args):
            if args[:3] == ('storage', 'objects', 'describe'):
                if args[3] not in objects:
                    raise RuntimeError(f'ERROR: (gcloud.storage.objects.describe) {args[3]} not found: 404.')
                return json.dumps(dict(generation='1', size=len(objects[args[3]])))
            self.assertEqual(args[:2], ('storage', 'cp'))
            source, destination = args[2:4]
            self.assertIn('--if-generation-match=0', args)
            if destination in objects:
                raise RuntimeError('HTTPError 412: At least one of the pre-conditions you specified did not hold.')
            objects[destination] = objects[source] if source.startswith('gs://') else Path(source).read_bytes()
            calls.append(args)
            return ''
        def read_sha256(uri):
            self.assertTrue(uri.endswith('#1'), uri)
            return hashlib.sha256(objects[uri[:-2]]).hexdigest()
        with patch.object(candidate, 'gcloud', side_effect=gcloud), \
                patch.object(candidate.put, 'read_sha256', side_effect=read_sha256):
            candidate.promote(receipt, f'harness/desktop/{VERSION}', 'harness/desktop/.ci/456-1')
            before, copied = copy.deepcopy(objects), len(calls)
            # A rerun finds every file and part already there with the same bytes: it copies nothing and succeeds.
            candidate.promote(receipt, f'harness/desktop/{VERSION}', 'harness/desktop/.ci/456-1')
            self.assertEqual((before, copied), (objects, len(calls)))
            # Different bytes at a release path fail loudly and stay.
            zip_path = f'gs://{BUCKET}/harness/desktop/{VERSION}/{candidate.FILES["tim-macos"]}'
            objects[zip_path] = b'other bytes'
            with self.assertRaisesRegex(RuntimeError, f'{re.escape(zip_path)} already holds different bytes'):
                candidate.promote(receipt, f'harness/desktop/{VERSION}', 'harness/desktop/.ci/456-1')
            self.assertEqual(objects[zip_path], b'other bytes')
            objects[zip_path] = before[zip_path]
        released = {name for name in objects if name.startswith(f'gs://{BUCKET}/harness/desktop/{VERSION}/')}
        self.assertEqual(released, {f'gs://{BUCKET}/harness/desktop/{VERSION}/{filename}' for filename in candidate.FILES.values()})
        for key, filename in candidate.FILES.items():
            self.assertEqual(objects[f'gs://{BUCKET}/harness/desktop/{VERSION}/{filename}'], payload(key))
        with tempfile.TemporaryDirectory() as folder:
            for name in candidate.publisher.PARTS:
                (Path(folder) / name).write_bytes(objects[f'gs://{BUCKET}/harness/desktop/.ci/456-1/{name}'])
            # publish takes the exact addresses promote wrote.
            entries = candidate.publisher.read_parts(Path(folder), VERSION, recorded(receipt['artifacts']),
                                                     f'https://cdn.autonomous.ai/harness/desktop/{VERSION}')
        self.assertEqual({key: entries[key].get('signature') for key in LINUX}, SIGNATURES)
        # Who built the installer goes with it, and is no other entry's.
        self.assertEqual({key: entry['built'] for key, entry in entries.items() if 'built' in entry}, {INSTALLER: '1.2.50'})
        self.assertFalse(any('metadata.json' in call[3] for call in calls))

    def test_promotion_refuses_a_receipt_holding_an_old_key_before_any_write(self):
        receipt = make_receipt()
        receipt['artifacts']['desktop-macos'] = dict(receipt['artifacts']['tim-macos'])
        with patch.object(candidate, 'gcloud') as gcloud:
            with self.assertRaisesRegex(ValueError, 'does not contain exactly 9 artifacts'):
                candidate.promote(receipt, f'harness/desktop/{VERSION}', 'harness/desktop/.ci/456-1')
            gcloud.assert_not_called()

    def test_promotion_refuses_a_receipt_whose_linux_entry_has_no_signature_before_any_write(self):
        receipt = make_receipt()
        del receipt['artifacts']['tim-linux-arm64']['signature']
        with patch.object(candidate, 'gcloud') as gcloud:
            with self.assertRaisesRegex(ValueError, r'tim-linux-arm64: signature refused \(missing\)'):
                candidate.promote(receipt, f'harness/desktop/{VERSION}', 'harness/desktop/.ci/456-1')
            gcloud.assert_not_called()

    def test_promotion_refuses_a_receipt_whose_installer_has_no_built_before_any_write(self):
        receipt = make_receipt()
        del receipt['artifacts'][INSTALLER]['built']
        with patch.object(candidate, 'gcloud') as gcloud:
            with self.assertRaisesRegex(ValueError, 'tim-windows-installer: .*built'):
                candidate.promote(receipt, f'harness/desktop/{VERSION}', 'harness/desktop/.ci/456-1')
            gcloud.assert_not_called()

    def test_destinations_and_source_generations_are_checked_before_writes(self):
        receipt = make_receipt()
        with patch.object(candidate, 'gcloud') as gcloud:
            for destination in ['harness/desktop/1.2.54', 'harness/desktop', '../anything', PREFIX]:
                with self.subTest(destination=destination), self.assertRaises(ValueError):
                    candidate.promote(receipt, destination, 'harness/desktop/.ci/456-1')
            gcloud.assert_not_called()

    def test_a_reused_candidates_files_are_compared_with_its_receipt(self):
        receipt = make_receipt()
        seen = []
        def check(receipt, built=VERSION):
            def files(entry):
                return payload(next(key for key, right in make_receipt()['artifacts'].items() if right['url'] == entry['url']), built)
            with patch.object(candidate.verification, 'download', side_effect=downloads(seen, files)), \
                    patch.object(candidate.verification, 'pinned_public_key', return_value=SIGNER.public_key), \
                    contextlib.redirect_stdout(io.StringIO()):
                candidate.check_sources(receipt)
        check(receipt)
        # Every file, at the generation the receipt pins.
        self.assertEqual(sorted(seen), sorted(entry['url'] for entry in receipt['artifacts'].values()))
        self.assertTrue(all(re.search(r'\?generation=[1-9]$', url) for url in seen), seen)
        x64, arm64 = LINUX
        changes = [(key, dict(sha256='0' * 64)) for key in candidate.FILES] + [(key, dict(size=99)) for key in candidate.FILES]
        changes += [(x64, dict(signature=SIGNATURES[arm64])), (arm64, dict(signature=SIGNATURES[x64]))]
        # The installer's version is read from the installer: the receipt cannot say another release built it.
        changes += [(INSTALLER, dict(built='1.2.54'))]
        for key, change in changes:
            with self.subTest(key=key, change=list(change)):
                changed = make_receipt()
                changed['artifacts'][key].update(change)
                with self.assertRaisesRegex(ValueError, "^the candidate's files could not be matched with its receipt, see each file above$"):
                    check(changed)
        # The last release's installer, kept, says its own version in this later release.
        check(make_receipt(built='1.2.50'), built='1.2.50')
        older = make_receipt(built='1.2.50')
        older['artifacts'][INSTALLER]['built'] = VERSION
        with self.assertRaisesRegex(ValueError, 'could not be matched with its receipt'):
            check(older, built='1.2.50')

    def test_sealing_rejects_missing_platform_or_wrong_source_url(self):
        receipt = make_receipt()
        identity = {key: receipt[key] for key in ['repository', 'run_id', 'run_attempt', 'source_sha', 'source_tree', 'build_inputs']}
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder)
            for name, keys in candidate.publisher.PARTS.items():
                part = {key: dict(receipt['artifacts'][key], url='https://example.com/unverified') for key in keys}
                (path / name).write_text(json.dumps(part))
            with patch.object(candidate, 'gcloud') as gcloud:
                sums = recorded(receipt['artifacts'])
                with self.assertRaisesRegex(ValueError, 'is not at the address of this release'):
                    candidate.seal(VERSION, BUCKET, PREFIX, path, sums, identity)
                # A file its job did not record is not sealed (#6365).
                for line in [sums.replace('Tim-macos.zip=', 'Tim-macos.zip=0.'), sums.split(' ', 1)[1], '']:
                    with self.subTest(line=line), self.assertRaisesRegex(ValueError, 'recorded|handed on'):
                        candidate.seal(VERSION, BUCKET, PREFIX, path, line, identity)
                gcloud.assert_not_called()
                (path / 'linux-arm64.json').unlink()
                with self.assertRaisesRegex(ValueError, 'expected 6 platform manifests.*start a new run'):
                    candidate.seal(VERSION, BUCKET, PREFIX, path, sums, identity)

    def test_the_seal_command_takes_the_recorded_sums_from_its_environment(self):
        identity = dict(repository=REPOSITORY)
        with tempfile.TemporaryDirectory() as folder, contextlib.chdir(folder), \
                patch.object(candidate, 'context', return_value=identity), \
                patch.object(candidate, 'seal', return_value=dict(artifacts={})) as seal, \
                patch.dict(os.environ, FILES_SHA256='the line'), contextlib.redirect_stdout(io.StringIO()):
            candidate.main(['seal', '--version', VERSION, '--bucket', BUCKET, '--prefix', PREFIX, '--parts', 'parts'])
        seal.assert_called_once_with(VERSION, BUCKET, PREFIX, Path('parts'), 'the line', identity)

    def test_sealing_checks_linux_signatures_with_the_key_it_is_given(self):
        receipt = make_receipt()
        identity = {key: receipt[key] for key in ['repository', 'run_id', 'run_attempt', 'source_sha', 'source_tree', 'build_inputs']}
        def key_of(uri):
            return next(key for key, filename in candidate.FILES.items() if uri.split('?')[0].endswith('/' + filename))
        def describe(uri):
            return dict(generation='7', size=receipt['artifacts'][key_of(uri)]['size'])
        download = downloads([], lambda entry: payload(key_of(entry['url'])))
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder)
            for name, keys in candidate.publisher.PARTS.items():
                part = {key: dict(receipt['artifacts'][key], url=f'https://storage.googleapis.com/{BUCKET}/{PREFIX}/{candidate.FILES[key]}')
                        for key in keys}
                (path / name).write_text(json.dumps(part))
            with patch.object(candidate, 'gcloud'), patch.object(candidate, 'describe', side_effect=describe), \
                    patch.object(candidate.verification, 'download', side_effect=download), contextlib.redirect_stdout(io.StringIO()):
                sums = recorded(receipt['artifacts'])
                sealed = candidate.seal(VERSION, BUCKET, PREFIX, path, sums, identity, public_key=SIGNER.public_key)
                with self.assertRaisesRegex(ValueError, 'failed verification'):
                    candidate.seal(VERSION, BUCKET, PREFIX, path, sums, identity)
        self.assertEqual({key: sealed['artifacts'][key]['signature'] for key in LINUX}, SIGNATURES)

    def test_cleanup_never_selects_production_recent_unknown_or_unpinned_objects(self):
        def object_at(prefix, name, days=8, generation='17'):
            return dict(name=f'{prefix}/{name}', generation=generation, creation_time=(NOW - timedelta(days=days)).isoformat())
        filename = candidate.FILES['tim-macos']
        old = object_at(PREFIX, filename)
        self.assertEqual(candidate.expired_objects([old], NOW), [f'{PREFIX}/{filename}#17'])
        self.assertEqual(candidate.expired_objects([object_at('harness/desktop/1.2.54', filename)], NOW), [])
        self.assertEqual(candidate.expired_objects([old, object_at(PREFIX, candidate.FILES['tim-linux-x64'], days=1)], NOW), [])
        self.assertEqual(candidate.expired_objects([old, object_at(PREFIX, 'unrecognized.txt')], NOW), [])
        self.assertEqual(candidate.expired_objects([object_at(PREFIX, filename, generation='')], NOW), [])
        for prefix in ['harness/desktop', '', PREFIX + '/../1.2.54', PREFIX + '/nested']:
            with self.subTest(prefix=prefix), self.assertRaises(ValueError):
                candidate.check_prefix(prefix)


if __name__ == '__main__':
    unittest.main()

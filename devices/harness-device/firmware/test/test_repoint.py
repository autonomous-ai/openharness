"""The checked repoint of a board's manifest entry to an image that board already published (#5361).

Both release tools take `--repoint X.Y.Z [--dry-run] [--sha256 HEX]` and hand the run to the one shared helper,
devices/firmware-release/repoint.py: the round dial's (`make upload-circle`, key commander) and this one for the Pro and
the Max. Every case runs a real tool against fake_gcloud.py, a fake bucket on disk; nothing touches a real bucket, the
network or ESP-IDF. After a repoint the next upload takes the version above the highest image in the board's bin/,
not the manifest's: the bad one stays published there and is never overwritten.
"""
from pathlib import Path
import hashlib
import json
import os
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest

HERE = Path(__file__).resolve().parent
DEVICES = HERE.parents[2]
PRO_TOOL = DEVICES / 'harness-pro/firmware/scripts/upload-firmware.sh'
CIRCLE_TOOL = DEVICES / 'harness-device/firmware/scripts/upload-firmware.sh'
# The Pro's fake bucket; the test lives here because the Pro tree must not name this one (test_tree_isolation.py).
FAKE = DEVICES / 'harness-pro/firmware/test/fake_gcloud.py'
META = 'harness/esp32/ota/metadata.json'
BOARDS = {
    'circle': ('commander', 'harness/esp32/bin', 'interns_commander'),
    'pro': ('harness-pro', 'harness/esp32-pro/bin', 'harness_pro'),
    'max': ('harness-max', 'harness/esp32-max/bin', 'harness_max'),
}


def app_image(version, project, tail=b''):
    """24-byte image header + 8-byte segment header, then esp_app_desc_t: magic, version[32], project_name[32]."""
    desc = (struct.pack('<IIII', 0xABCD5432, 0, 0, 0) + version.encode().ljust(32, b'\0')
            + project.encode().ljust(32, b'\0'))
    return b'\xe9' + bytes(0x1f) + desc + b'fake image ' + tail + bytes(256)


class Repoint(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix='harness-repoint-'))
        self.addCleanup(shutil.rmtree, self.tmp)
        self.root = self.tmp / 'bucket'
        self.state = self.tmp / 'state.json'
        self.state.write_text(json.dumps({'counter': 100, 'gens': {}, 'headers': {}}))
        self.log = self.tmp / 'gcloud.log'
        self.log.write_text('')
        bindir = self.tmp / 'bin'
        bindir.mkdir()
        gcloud = bindir / 'gcloud'
        gcloud.write_text('#!/bin/sh\nexec "%s" -I "%s" "$@"\n' % (sys.executable, FAKE))
        gcloud.chmod(0o755)
        self.env = {k: v for k, v in os.environ.items() if not k.startswith(('FAKE_', 'GCS_', 'OTA_', 'METADATA_'))}
        self.env.update(PATH=f'{bindir}{os.pathsep}{os.environ["PATH"]}', GCS_BUCKET='fake',
                        GCS_PUBLIC_BASE_URL='https://cdn.example/fake', FAKE_GCS_ROOT=str(self.root),
                        FAKE_GCS_STATE=str(self.state), FAKE_GCS_LOG=str(self.log))
        # Each board published 0.1.35 then 0.1.36, and its manifest entry names 0.1.36.
        manifest = {'other': {'keep': 'me'}}
        for board, (key, folder, project) in BOARDS.items():
            for version in ('0.1.35', '0.1.36'):
                self.put(f'{folder}/{version}.bin', app_image(version, project))
            manifest[key] = self.entry(board, '0.1.36')
        self.put(META, (json.dumps(manifest, indent=2) + '\n').encode())

    def put(self, path, data):
        full = self.root / path
        full.parent.mkdir(parents=True, exist_ok=True)
        full.write_bytes(data)
        state = json.loads(self.state.read_text())
        state['counter'] += 1
        state['gens'][path] = state['counter']
        self.state.write_text(json.dumps(state))

    def entry(self, board, version):
        folder = BOARDS[board][1]
        data = (self.root / f'{folder}/{version}.bin').read_bytes()
        return {'version': version, 'url': f'https://cdn.example/fake/{folder}/{version}.bin',
                'sha256': hashlib.sha256(data).hexdigest(), 'size': len(data)}

    def manifest(self):
        return json.loads((self.root / META).read_text())

    def writes(self):
        """The gcloud calls that wrote an object."""
        calls = [json.loads(line) for line in self.log.read_text().splitlines()]
        return [c for c in calls if c[:2] == ['storage', 'cp'] and c[-1].startswith('gs://')]

    def run_tool(self, board, *args, **env):
        if board == 'circle':
            cmd = ['bash', str(CIRCLE_TOOL), *args]
        else:
            cmd = ['bash', str(PRO_TOOL), '--board', board, *args]
        return subprocess.run(cmd, env={**self.env, **env}, capture_output=True, text=True, timeout=60)

    def repoint(self, board, *args, **env):
        return self.run_tool(board, '--repoint', '0.1.35', *args, **env)

    def test_repoints_each_board_to_its_own_earlier_image_and_prints_the_change(self):
        for board, (key, _, _) in BOARDS.items():
            with self.subTest(board=board):
                before = self.manifest()
                old, new = self.entry(board, '0.1.36'), self.entry(board, '0.1.35')
                r = self.repoint(board)
                self.assertEqual(r.returncode, 0, r.stderr)
                after = self.manifest()
                # It records the version it stepped back from: no release takes it again (#5361).
                self.assertEqual(after[key], {**new, 'withdrawn': ['0.1.36']})
                self.assertEqual({k: v for k, v in after.items() if k != key},
                                 {k: v for k, v in before.items() if k != key}, 'only its own key changes')
                self.assertIn(f"{key}: 0.1.36 (sha256 {old['sha256']}, {old['size']} bytes) -> "
                              f"0.1.35 (sha256 {new['sha256']}, {new['size']} bytes)", r.stdout)
                # The write is generation-checked, and no image is ever written.
                manifest_writes = [c for c in self.writes() if c[-1] == f'gs://fake/{META}']
                self.assertTrue(manifest_writes)
                self.assertTrue(all(any(f.startswith('--if-generation-match=') for f in c) for c in manifest_writes))
                self.assertFalse([c for c in self.writes() if c[-1].endswith('.bin')])

    def test_a_repeat_run_changes_nothing_and_says_so(self):
        self.assertEqual(self.repoint('pro').returncode, 0)
        writes = len(self.writes())
        r = self.repoint('pro')
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn('harness-pro already at 0.1.35; nothing changed', r.stdout)
        self.assertEqual(len(self.writes()), writes)

    def test_dry_run_prints_the_change_and_writes_nothing(self):
        before = self.manifest()
        r = self.repoint('max', '--dry-run')
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn('DRY RUN', r.stdout)
        self.assertIn('harness-max: 0.1.36', r.stdout)
        self.assertEqual(self.manifest(), before)
        self.assertEqual(self.writes(), [])

    def refused(self, board, needle, *args, **env):
        before = self.manifest()
        r = self.run_tool(board, *args, **env)
        self.assertEqual(r.returncode, 1, r.stdout + r.stderr)
        self.assertIn(needle, r.stderr)
        self.assertNotIn('Traceback', r.stderr)
        self.assertEqual(self.manifest(), before, 'a refusal writes nothing')
        self.assertEqual(self.writes(), [])

    def test_refuses_a_missing_image(self):
        self.refused('circle', 'harness/esp32/bin/0.1.34.bin does not exist', '--repoint', '0.1.34')

    def test_refuses_a_size_that_does_not_match_the_bucket(self):
        self.refused('pro', 'size mismatch', '--repoint', '0.1.35',
                     FAKE_DESCRIBE_SIZE_FOR='harness/esp32-pro/bin/0.1.35.bin', FAKE_DESCRIBE_SIZE='7')

    def test_refuses_a_sha256_other_than_the_one_given(self):
        self.refused('pro', 'sha256 mismatch', '--repoint', '0.1.35', '--sha256', '0' * 64)

    def test_refuses_another_boards_image_in_its_path(self):
        self.put('harness/esp32-pro/bin/0.1.35.bin', app_image('0.1.35', 'harness_max'))
        self.refused('pro', "project is 'harness_max', want harness_pro", '--repoint', '0.1.35')

    def test_refuses_an_image_whose_own_version_is_another(self):
        self.put('harness/esp32-max/bin/0.1.35.bin', app_image('0.1.30', 'harness_max'))
        self.refused('max', "version is '0.1.30', want 0.1.35", '--repoint', '0.1.35')

    def test_refuses_a_version_not_below_the_published_one(self):
        self.put('harness/esp32-pro/bin/0.1.37.bin', app_image('0.1.37', 'harness_pro'))
        self.refused('pro', '0.1.37 is not below the published 0.1.36', '--repoint', '0.1.37')

    def test_refuses_a_version_that_is_not_plain(self):
        self.refused('circle', "'0.1.35-rc' is not X.Y.Z", '--repoint', '0.1.35-rc')

    def test_a_manifest_that_changed_meanwhile_is_not_overwritten(self):
        r = self.repoint('pro', FAKE_BUMP_AFTER_READ=META)
        self.assertEqual(r.returncode, 1, r.stdout)
        self.assertIn('the manifest changed since it was read', r.stderr)
        self.assertEqual(self.manifest()['harness-pro'], self.entry('pro', '0.1.36'))
        self.assertEqual(self.manifest()['racer'], {'version': '9.9.9'})

    def test_reads_the_manifest_back_and_fails_loudly_when_it_differs(self):
        r = self.repoint('circle', FAKE_CORRUPT_WRITE=META)
        self.assertEqual(r.returncode, 1, r.stdout)
        self.assertIn('the manifest read back is not what was written', r.stderr)
        calls = [json.loads(line) for line in self.log.read_text().splitlines()]
        write = max(i for i, c in enumerate(calls) if c[:2] == ['storage', 'cp'] and c[-1] == f'gs://fake/{META}')
        self.assertTrue([c for c in calls[write + 1:] if c[:2] == ['storage', 'cp'] and c[-2].startswith(f'gs://fake/{META}#')],
                        'the manifest is read again after the write')

    def test_after_a_repoint_no_build_run_skips_the_bad_version_too(self):
        # A build-release/ still holding the bad image must not publish it again: a --no-build run bumps from the
        # withdrawn version, and the dial refuses it as an explicit version.
        self.assertEqual(self.repoint('pro').returncode, 0)
        r = self.run_tool('pro', '--version-test', str(self.root / META))
        self.assertIn('>> next version: 0.1.37', r.stdout + r.stderr)
        self.assertEqual(self.repoint('circle').returncode, 0)
        r = self.run_tool('circle', '--no-build', '--next-test', str(self.root / META))
        self.assertIn('>> next version: 0.1.37', r.stdout, r.stderr)
        r = self.run_tool('circle', '--next-test', str(self.root / META), '0.1.36')
        self.assertNotEqual(r.returncode, 0, r.stdout)
        self.assertIn('0.1.36 was withdrawn by a repoint', r.stderr)

    def test_refuses_flags_a_repoint_does_not_take(self):
        for board, args in (('pro', ['--repoint', '0.1.35', '--no-build']), ('pro', ['--sha256', 'a' * 64]),
                            ('circle', ['--repoint', '0.1.35', '--no-build']), ('circle', ['--repoint', '0.1.35', '0.1.35']),
                            ('circle', ['--sha256', 'a' * 64])):
            with self.subTest(board=board, args=args):
                r = self.run_tool(board, *args)
                self.assertNotEqual(r.returncode, 0, r.stdout)
                self.assertEqual(self.writes(), [])

    def test_the_dial_refuses_a_second_sha256(self):
        sha = self.entry('circle', '0.1.35')['sha256']   # the right one, twice: only the wrapper can refuse it
        self.refused('circle', '--sha256 takes one sha256', '--repoint', '0.1.35', '--sha256', sha, '--sha256', sha)

    def test_a_release_keeps_the_withdrawn_versions_and_a_repoint_never_goes_back_to_one(self):
        self.assertEqual(self.repoint('pro').returncode, 0)
        # The next release's merge carries the list (the Pro tool's offline merge, as an upload runs it).
        r = self.run_tool('pro', '--merge-test', str(self.root / META))
        self.assertEqual(r.returncode, 0, r.stderr)
        released = json.loads(r.stdout)['harness-pro']
        self.assertEqual((released['version'], released['withdrawn']), ('9.9.9', ['0.1.36']))
        # 0.1.37 shipped and was bad too: "go back one" to 0.1.36 must not land on the first bad one.
        self.put('harness/esp32-pro/bin/0.1.37.bin', app_image('0.1.37', 'harness_pro'))
        manifest = self.manifest()
        manifest['harness-pro'] = {**self.entry('pro', '0.1.37'), 'withdrawn': ['0.1.36']}
        self.put(META, (json.dumps(manifest, indent=2) + '\n').encode())
        self.log.write_text('')   # the first repoint's write is not this refusal's
        self.refused('pro', '0.1.36 was withdrawn by a repoint', '--repoint', '0.1.36')

    def test_refuses_a_withdrawn_that_is_not_a_list(self):
        for bad in ('', {}, 0, None, '0.1.36'):
            with self.subTest(bad=bad):
                self.setUp()
                manifest = self.manifest()
                manifest['harness-pro']['withdrawn'] = bad
                self.put(META, (json.dumps(manifest, indent=2) + '\n').encode())
                self.refused('pro', 'withdrawn', '--repoint', '0.1.35')
                r = self.run_tool('pro', '--version-test', str(self.root / META))
                self.assertNotEqual(r.returncode, 0, r.stdout)

    def test_refuses_a_manifest_with_nan(self):
        self.put(META, (self.root / META).read_bytes().replace(b'"keep": "me"', b'"keep": NaN'))
        self.refused('pro', 'NaN', '--repoint', '0.1.35')

    def test_a_listed_version_past_six_digits_is_not_a_version(self):
        self.assertEqual(self.repoint('pro').returncode, 0)
        self.put('harness/esp32-pro/bin/1234567.0.0.bin', b'stray')
        r = self.run_tool('pro', '--next-test', str(self.root / META))
        self.assertIn('>> next version: 0.1.37', r.stdout, r.stderr)

    def test_refuses_the_dials_manifest_overrides(self):
        for name, value in (('METADATA_PATH', 'staging/metadata.json'), ('OTA_KEY', 'other'), ('GCS_PATH', 'x/1.bin')):
            with self.subTest(name=name):
                self.refused('circle', f'--repoint ignores {name}', '--repoint', '0.1.35', **{name: value})

    def test_refuses_a_public_base_other_than_the_published_entrys(self):
        for base in ('https://elsewhere.example/fake', 'https://cdn.example'):   # another host; a prefix of it
            with self.subTest(base=base):
                self.refused('max', 'GCS_PUBLIC_BASE_URL', '--repoint', '0.1.35', GCS_PUBLIC_BASE_URL=base)

    def test_a_read_back_that_differs_says_the_manifest_was_written(self):
        r = self.repoint('pro', FAKE_CORRUPT_WRITE=META)
        self.assertIn('the manifest WAS written', r.stderr)
        self.assertNotIn('Traceback', r.stderr)

    def test_after_a_repoint_the_next_pro_upload_skips_the_bad_version(self):
        self.assertEqual(self.repoint('pro').returncode, 0)
        r = self.run_tool('pro', '--next-test', str(self.root / META))
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn('>> next version: 0.1.37', r.stdout)

    def test_after_a_repoint_the_next_circle_upload_skips_the_bad_version(self):
        self.assertEqual(self.repoint('circle').returncode, 0)
        r = self.run_tool('circle', '--next-test', str(self.root / META))
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn('>> next version: 0.1.37', r.stdout)


if __name__ == '__main__':
    unittest.main()

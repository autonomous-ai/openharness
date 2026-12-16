"""`make upload-circle` publishes only the image its build dry run built (#5524), against test_upload_manifest.py's
fake bucket, gcloud, idf.py and ESP-IDF (its UploadTree fixture).

A build dry run, from a clean tree, builds into a fresh folder, prints the version and sha256, and records {board,
version, commit, sha256, at}, the commit and time taken with the release lock, before the build. The publish, from a
clean tree, refuses unless that record is of this version and commit, made since HEAD last moved, with this build's
sha256. A file of its own, so neither file nears CI's 120 s per file. Nothing touches a real bucket, the network,
ESP-IDF or the real ~/.local/state.
"""
from pathlib import Path
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import unittest

from test_upload_manifest import BIN_OBJ, FAKE_IDF, IMAGE, META, VER, UploadTree, destination, fake_idf


class DryRunGate(UploadTree):
    # THE PUBLISH SENDS ONLY WHAT ITS BUILD DRY RUN BUILT (#5524). A build dry run builds into a fresh folder, prints
    # the version and sha256, and records {board, version, commit, sha256, at}; the publish rebuilds and refuses
    # unless that record is of this version and commit, made since HEAD last moved, with this build's sha256.
    def test_dry_run_builds_fresh_and_the_publish_sends_its_image(self):
        self.seed(META, {'harness-pro': {'version': '0.1.25'}, 'commander': {'version': '1.2.2'}})
        fresh = self.fw / 'build-dryrun'
        fresh.mkdir()
        (fresh / 'left-over').write_text('an earlier build')
        self.assertEqual(self.run_upload('--dry-run'), 0, self.out)
        sha = hashlib.sha256(IMAGE).hexdigest()
        self.assertIn(f'>> DRY RUN: nothing is uploaded. {VER} (sha256={sha}, {len(IMAGE)} bytes) would go to '
                      f'gs://fake/{BIN_OBJ}', self.out)
        self.assertFalse((fresh / 'left-over').exists(), 'the dry run builds into a fresh folder')
        self.assertEqual((fresh / 'interns_commander.bin').read_bytes(), IMAGE)
        self.assertEqual(json.loads(self.idf_log.read_text().splitlines()[-1])[3], os.path.realpath(fresh))
        record = json.loads(self.record.read_text())
        self.assertEqual({k: record[k] for k in ('board', 'version', 'commit', 'sha256')},
                         {'board': 'circle', 'version': VER, 'commit': self.git('rev-parse', 'HEAD'), 'sha256': sha})
        self.assertEqual([c for c in self.calls() if (destination(c) or '').startswith('gs://')], [])
        self.assertFalse((self.root / BIN_OBJ).exists())
        # The publish rebuilds, in build-prod/, and sends the same bytes.
        (self.build / 'interns_commander.bin').unlink()
        self.assertEqual(self.run_upload(default=()), 0, self.out)
        self.assertIn(f'fake idf.py: built {VER}', self.out)
        self.assertIn('>> matches the build dry run recorded at ', self.out)
        self.assertEqual(hashlib.sha256((self.root / BIN_OBJ).read_bytes()).hexdigest(), record['sha256'])
        self.assert_commander(self.manifest())

    def assert_publish_refused(self, *messages, args=(), **hooks):
        before, gen = (self.root / META).read_bytes(), self.gen(META)
        self.assertNotEqual(self.run_upload(*args, **hooks), 0, self.out)
        for message in messages:
            self.assertIn(message, self.out)
        self.assertNotIn('Traceback', self.out)
        self.assertEqual([c for c in self.calls() if (destination(c) or '').startswith('gs://')], [])
        self.assertEqual(((self.root / META).read_bytes(), self.gen(META)), (before, gen))
        self.assertFalse((self.root / BIN_OBJ).exists())

    def test_a_build_that_differs_from_its_dry_run_is_refused(self):
        self.seed(META, {'harness-pro': {'version': '0.1.25'}, 'commander': {'version': '1.2.2'}})
        self.dry_run()
        was = json.loads(self.record.read_text())['sha256']
        self.assert_publish_refused('refused: the build changed since the dry run',
                                    "the dry run's was " + was, 'Dry-run again (--dry-run), then publish.',
                                    args=(VER,), FAKE_BUILD_NONCE='built later')
        now = hashlib.sha256((self.build / 'interns_commander.bin').read_bytes()).hexdigest()
        self.assertNotEqual(now, was)
        self.assertIn(f"this build's sha256 is {now}", self.out)

    FIRST = 'Run a build dry run first (--dry-run, without --no-build), then publish.'

    def test_a_publish_with_no_dry_run_record_is_refused(self):
        self.seed(META, {'harness-pro': {'version': '0.1.25'}, 'commander': {'version': '1.2.2'}})
        self.assert_publish_refused(f'refused: no build dry run of circle is recorded ({self.record})', self.FIRST)
        self.assertFalse(self.record.exists())

    def test_a_dry_run_record_older_than_the_checkout_is_refused(self):
        self.seed(META, {'harness-pro': {'version': '0.1.25'}, 'commander': {'version': '1.2.2'}})
        self.dry_run()
        # The same commit checked out again, later: the record is older than this checkout.
        self.git('checkout', '-q', '--detach', 'HEAD', GIT_COMMITTER_DATE=f'@{int(time.time()) + 100} +0000')
        self.assert_publish_refused('before HEAD last moved', self.FIRST)

    def test_a_dry_run_record_of_another_version_or_commit_is_refused(self):
        self.seed(META, {'harness-pro': {'version': '0.1.25'}, 'commander': {'version': '1.2.2'}})
        self.dry_run('1.2.4')
        self.assert_publish_refused('the recorded build dry run is circle 1.2.4 at commit', f'this publish is circle {VER}',
                                    self.FIRST)
        self.setUp()
        self.seed(META, {'harness-pro': {'version': '0.1.25'}, 'commander': {'version': '1.2.2'}})
        self.dry_run()
        old = self.git('rev-parse', 'HEAD')
        self.git('commit', '-q', '--no-verify', '--allow-empty', '-m', 'next')
        self.assert_publish_refused(f'the recorded build dry run is circle {VER} at commit {old[:12]}; this publish is '
                                    f"circle {VER} at commit {self.git('rev-parse', '--short=12', 'HEAD')}", self.FIRST)

    def test_a_dirty_tree_is_refused_before_the_build(self):
        self.seed(META, {'harness-pro': {'version': '0.1.25'}, 'commander': {'version': '1.2.2'}})
        self.dry_run()
        (self.fw / 'extra.c').write_text('int x;\n')
        self.assert_publish_refused('refused: the tree has 1 uncommitted change(s) '
                                    '(devices/harness-device/firmware/extra.c)', args=(VER,))
        self.assertEqual(self.idf_log.read_text(), '')
        self.assertNotIn('>> version:', self.out)   # before version.txt is written

    def test_dry_run_without_a_build_records_nothing(self):
        self.seed(META, {'harness-pro': {'version': '0.1.25'}, 'commander': {'version': '1.2.2'}})
        self.assertEqual(self.run_upload('--dry-run', '--no-build'), 0, self.out)
        self.assertIn(f'>> DRY RUN: nothing is uploaded. {VER} (sha256={hashlib.sha256(IMAGE).hexdigest()}', self.out)
        self.assertEqual(self.idf_log.read_text(), '')
        self.assertFalse(self.record.exists())
        self.assertNotIn('recorded', self.out)

    def test_a_dry_run_on_a_dirty_tree_is_refused(self):
        self.seed(META, {'harness-pro': {'version': '0.1.25'}, 'commander': {'version': '1.2.2'}})
        (self.fw / 'extra.c').write_text('int x;\n')
        self.assert_publish_refused('refused: the tree has 1 uncommitted change(s) '
                                    '(devices/harness-device/firmware/extra.c)', args=('--dry-run', VER))
        self.assertEqual(self.idf_log.read_text(), '')
        self.assertNotIn('>> version:', self.out)   # before version.txt is written
        self.assertFalse(self.record.exists())

    # A build of uncommitted code is never published: a restore writes no reflog entry, so only the dry run's own
    # clean tree check stops its record.
    def test_a_dirty_dry_run_then_a_restore_then_a_no_build_publish_is_refused(self):
        self.seed(META, {'harness-pro': {'version': '0.1.25'}, 'commander': {'version': '1.2.2'}})
        with open(self.fw / '.gitignore', 'a') as f:
            f.write('# uncommitted\n')
        self.assertNotEqual(self.run_upload('--dry-run', VER), 0, self.out)
        self.git('restore', '.')
        self.assert_publish_refused(f'refused: no build dry run of circle is recorded ({self.record})', self.FIRST,
                                    args=('--no-build', VER))

    # A tree changed during the dry run's build is refused after it: the image may hold the change, and a restore then
    # writes no reflog entry, so the record would pass a --no-build publish. The version.txt the run bumps is its own.
    def test_a_tree_changed_during_the_dry_run_build_is_refused_and_nothing_is_recorded(self):
        self.seed(META, {'harness-pro': {'version': '0.1.25'}, 'commander': {'version': '1.2.2'}})
        # The fixture's fake idf.py, after someone edits a tracked file while it builds.
        edit = ('import os\nwith open(os.environ["FAKE_BUILD_EDIT"], "a") as f:\n'
                '    f.write("# during the build\\n")\n')
        (self.tmp / 'bin/idf.py').write_text('#!' + sys.executable + ' -I\n' + edit + FAKE_IDF)
        self.assert_publish_refused('refused: the tree changed during the build: it has 1 uncommitted change(s) '
                                    '(devices/harness-device/firmware/.gitignore)', args=('--dry-run', VER),
                                    FAKE_BUILD_EDIT=str(self.fw / '.gitignore'))
        self.assertIn(f'fake idf.py: built {VER}', self.out)
        self.assertFalse(self.record.exists())
        self.git('restore', '.')
        self.assert_publish_refused(f'refused: no build dry run of circle is recorded ({self.record})', self.FIRST,
                                    args=('--no-build', VER))

    def test_a_commit_during_the_dry_run_build_gives_a_record_the_publish_refuses(self):
        self.seed(META, {'harness-pro': {'version': '0.1.25'}, 'commander': {'version': '1.2.2'}})
        first = self.git('rev-parse', 'HEAD')
        self.dry_run(FAKE_BUILD_COMMIT='1')
        self.assertNotEqual(self.git('rev-parse', 'HEAD'), first)
        self.assertEqual(json.loads(self.record.read_text())['commit'], first)
        self.assert_publish_refused(f'the recorded build dry run is circle {VER} at commit {first[:12]}', self.FIRST,
                                    args=(VER,))

    # The lock comes before the clean tree check: a publish started while a dry run builds in this checkout (its
    # version.txt bumped, so the tree is not clean) names the run, not the change.
    def test_a_publish_during_a_release_in_this_checkout_says_another_is_running(self):
        self.seed(META, {'harness-pro': {'version': '0.1.25'}, 'commander': {'version': '1.2.2'}})
        helper = self.tmp / 'devices/firmware-release/dry_run_record.py'
        subprocess.run([sys.executable, '-I', str(helper), 'lock', 'circle', str(os.getpid())], env=self.env,
                       check=True, capture_output=True)
        self.addCleanup(subprocess.run, [sys.executable, '-I', str(helper), 'unlock', 'circle', str(os.getpid())],
                        env=self.env)
        (self.fw / 'version.txt').write_text('9.9.9\n')
        for args in ((VER,), ('--dry-run', VER)):
            with self.subTest(args=args):
                self.assert_publish_refused(f'refused: another release of circle is running (pid {os.getpid()}; '
                                            f"lock {self.state_home / 'harness/firmware-dryrun/circle.lock'})",
                                            args=args)
                self.assertNotIn('uncommitted', self.out)
                self.assertEqual(self.idf_log.read_text(), '')

    # ESP-IDF 5.5.4 only: one commit builds one image only with one toolchain, never with an idf.py on PATH.
    def test_a_build_with_no_esp_idf_at_idf_dir_is_refused(self):
        self.seed(META, {'harness-pro': {'version': '0.1.25'}, 'commander': {'version': '1.2.2'}})
        missing = self.tmp / 'no-idf'
        for args in (('--dry-run', VER), (VER,)):
            with self.subTest(args=args):
                self.assert_publish_refused(f'refused: no ESP-IDF 5.5.4 at {missing}: {missing}/export.sh is missing. '
                                            'Install it there (or set IDF_DIR), or pass --no-build.', args=args,
                                            IDF_DIR=str(missing))
                self.assertEqual(self.idf_log.read_text(), '')
                self.assertFalse(self.record.exists())

    # And by its version (its tools/cmake/version.cmake): another release at IDF_DIR never builds a release either.
    def test_a_build_with_another_esp_idf_at_idf_dir_is_refused(self):
        self.seed(META, {'harness-pro': {'version': '0.1.25'}, 'commander': {'version': '1.2.2'}})
        other = self.tmp / 'idf-5.5.3'
        fake_idf(other, '5.5.3')
        for args in (('--dry-run', VER), (VER,)):
            with self.subTest(args=args):
                self.assert_publish_refused(f'refused: the ESP-IDF at {other} is 5.5.3, not 5.5.4. One commit builds '
                                            'one image only with one toolchain: install 5.5.4 there (or set IDF_DIR), '
                                            'or pass --no-build.', args=args, IDF_DIR=str(other))
                self.assertEqual(self.idf_log.read_text(), '')
                self.assertFalse(self.record.exists())

    # A checkout reached through a symlink (macOS's /tmp is one) builds at its real paths: IDF maps only the build
    # folder's real path out of the image (-fdebug-prefix-map), so one spelled through the link stayed in every unit's
    # DW_AT_comp_dir, and the same commit built other bytes there.
    def test_a_checkout_reached_through_a_symlink_builds_at_its_real_paths(self):
        self.seed(META, {'harness-pro': {'version': '0.1.25'}, 'commander': {'version': '1.2.2'}})
        links = Path(tempfile.mkdtemp(prefix='harness-link-'))
        self.addCleanup(shutil.rmtree, links)
        (links / 'checkout').symlink_to(self.tmp)
        real = os.path.realpath(self.fw)
        self.fw = links / 'checkout/devices/harness-device/firmware'

        def built_at():
            args = json.loads(self.idf_log.read_text().splitlines()[-1])
            return args[args.index('-C') + 1], args[args.index('-B') + 1]
        self.assertEqual(self.run_upload('--dry-run', VER), 0, self.out)
        self.assertEqual(built_at(), (real, os.path.join(real, 'build-dryrun')))
        # The publish's build folder, given through the link too.
        self.assertEqual(self.run_upload(VER, BUILD_DIR=str(links / 'checkout/build')), 0, self.out)
        self.assertEqual(built_at(), (real, os.path.realpath(self.tmp / 'build')))
        self.assertIn('>> matches the build dry run recorded at ', self.out)


if __name__ == '__main__':
    unittest.main()

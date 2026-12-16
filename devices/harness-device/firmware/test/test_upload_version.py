"""`make upload-circle` publishes only a version that may go out (#5068, #5069, #5075), against
test_upload_manifest.py's fake bucket, gcloud, idf.py and ESP-IDF (its UploadTree fixture).

A published version that cannot be read stops the release, as does a version not higher than it or an image stamped
with another, and a run that stops puts version.txt back as it found it. A file of its own, so no file nears CI's 120 s
per file (#5524). Nothing touches a real bucket, the network, ESP-IDF or the real ~/.local/state.
"""
import json
import os
import unittest

from test_upload_manifest import BIN_OBJ, IMAGE, META, VER, UploadTree, app_image

NO_DESC_IMAGE = b'\xe9fake commander image\x00' * 64   # no app description at 0x20
# A build bumps from the highest image in the dial's bin/ too (#5361): the one bucket call a build makes before it.
LISTED = ['storage', 'ls', 'gs://fake/harness/esp32/bin/']


class UploadVersion(UploadTree):

    # A FAILED READ OF THE PUBLISHED VERSION STOPS THE UPLOAD (#5068, #5069), as a failed read of the manifest
    # does in the merge (#5051). version.txt is never the fallback: a stale one (1.2.2 here, with 1.2.3 or later
    # possibly out) would be bumped, or published as it is, below the version already out. Every form stops
    # before the build and the bucket, and leaves version.txt as it was.
    UNREAD_FORMS = (('--no-build',), ('--no-build', VER), (), (VER,))

    def assert_unread_stops(self, manifest, *messages, forms=UNREAD_FORMS):
        for args in forms:
            with self.subTest(args=args):
                self.setUp()
                (self.fw / 'version.txt').write_text('1.2.2\n')
                if manifest is not None:
                    self.seed(META, manifest)
                self.assertNotEqual(self.run_upload(*args, default=()), 0, self.out)
                self.assertIn(f'abort: cannot read {self.root.as_uri()}/{META}', self.out)
                for message in messages:
                    self.assertIn(message, self.out)
                self.assertNotIn('Traceback', self.out)
                self.assertNotIn('falling back', self.out)
                self.assertEqual(self.idf_log.read_text(), '')
                self.assertEqual(self.calls(), [['storage', '--help']])
                self.assertEqual((self.fw / 'version.txt').read_text(), '1.2.2\n')
                self.assertFalse((self.root / BIN_OBJ).exists())
                if manifest is not None:
                    self.assertEqual((self.root / META).read_bytes(), manifest)

    def test_missing_public_manifest_stops(self):  # (1) curl fails
        abort = f'/{META}: curl failed (its error is above)'   # after the URL, which each form's setUp() makes anew
        self.assert_unread_stops(None, 'curl: (', abort)
        # curl's own error goes to the terminal, never into the manifest, and comes just before the abort.
        self.assertLess(self.out.index('curl: ('), self.out.index(abort), self.out)

    def test_invalid_public_manifest_stops(self):  # (2)
        self.assert_unread_stops(b'{"harness-pro": ', 'manifest is not valid JSON')

    def test_non_object_public_manifest_stops(self):
        self.assert_unread_stops(b'["harness-pro"]', 'manifest is not a JSON object')

    # A commander entry whose version is not X.Y.Z stops the upload, as in devices/harness-pro's script: it is
    # never bumped from, and an explicit version does not skip it.
    def test_commander_version_not_xyz_stops(self):
        for entry in ({'version': '1.2'}, {'version': '1.2.3-beta'}, {'version': 7}, {}):
            with self.subTest(entry=entry):
                self.assert_unread_stops(json.dumps({'commander': entry}).encode(), 'is not X.Y.Z')

    # A commander entry that is not an object stops too, naming the key and what it found (#5109): falsy ones
    # included, as only a missing key or null is absent. A long one is cut to 60 characters. The first runs every
    # argument form; the others one each, as the entry is read the same way whatever the arguments (CI runs this
    # file under a 120 s limit).
    def test_non_object_commander_entry_stops(self):
        long = list(range(100))
        for i, (entry, found) in enumerate((
                ([1, 2], 'array [1, 2]'), ('x', "string 'x'"), ('', "string ''"), (0, 'number 0'), ([], 'array []'),
                (False, 'boolean False'), ('1.2.2', "string '1.2.2'"), (long, 'array ' + repr(long)[:60]))):
            with self.subTest(entry=entry):
                self.assert_unread_stops(json.dumps({'commander': entry}).encode(),
                                         f'/{META}: manifest commander entry is {found}, not an object',
                                         forms=self.UNREAD_FORMS if i == 0 else self.UNREAD_FORMS[:1])

    # --no-build (#5067): the image in the build dir must be the version it goes out as. The real call is
    # `make upload-circle ARGS=--no-build`, which bumps the published 1.2.2 to VER; both forms are run.
    def assert_image_refused(self, image, image_says):
        for args in (('--no-build',), ('--no-build', VER)):
            with self.subTest(args=args):
                self.setUp()
                (self.build / 'interns_commander.bin').write_bytes(image)
                self.seed(META, {'harness-pro': {'version': '0.1.25'}, 'commander': {'version': '1.2.2'}})
                before, gen = (self.root / META).read_bytes(), self.gen(META)
                self.assertNotEqual(self.run_upload(*args), 0, self.out)
                self.assertIn('abort:', self.out)
                self.assertIn(image_says, self.out)
                self.assertIn(f'{VER} is being published', self.out)
                self.assertIn('fullclean', self.out)
                self.assertIn('run again without --no-build', self.out)
                self.assertIn('>> restored version.txt as it was before the run', self.out)
                # Stopped before the bucket: no describe, no read, no write.
                self.assertEqual(self.calls(), [['storage', '--help']])
                self.assertEqual(((self.root / META).read_bytes(), self.gen(META)), (before, gen))
                self.assertFalse((self.root / BIN_OBJ).exists())

    def test_no_build_image_of_an_older_version_stops(self):
        self.assert_image_refused(app_image('1.2.2'), 'app version 1.2.2')

    def test_no_build_image_without_an_app_description_stops(self):
        self.assert_image_refused(NO_DESC_IMAGE, 'no app description')

    def test_no_build_matching_image_publishes_when_bumped(self):
        # The explicit-version form is every other success case above (test_other_boards_keys_survive, ...).
        self.seed(META, {'harness-pro': {'version': '0.1.25'}, 'commander': {'version': '1.2.2'}})
        self.recorded()
        self.assertEqual(self.run_upload('--no-build'), 0, self.out)
        self.assertIn('>> version: 1.2.2 -> 1.2.3', self.out)
        self.assert_commander(self.manifest())
        self.assertEqual((self.root / BIN_OBJ).read_bytes(), IMAGE)

    # A build (#5069): build-prod/ is reused between releases, so a PROJECT_VER cached in its CMake cache can
    # beat version.txt, as 0.0.94-habitat did on 2026-09-29. A built image is checked like a --no-build one.
    def test_build_stamped_with_another_version_stops(self):
        for args in ((VER,), ()):
            with self.subTest(args=args):
                self.setUp()
                (self.build / 'interns_commander.bin').unlink()
                self.seed(META, {'harness-pro': {'version': '0.1.25'}, 'commander': {'version': '1.2.2'}})
                before, gen = (self.root / META).read_bytes(), self.gen(META)
                self.assertNotEqual(self.run_upload(*args, default=(), FAKE_BUILD_VERSION='0.0.94-habitat'), 0, self.out)
                self.assertIn('fake idf.py: built 0.0.94-habitat', self.out)
                self.assertIn('abort:', self.out)
                self.assertIn('app version 0.0.94-habitat', self.out)
                self.assertIn(f'{VER} is being published', self.out)
                self.assertIn('PROJECT_VER in its CMake cache', self.out)
                self.assertIn('fullclean', self.out)
                self.assertNotIn('--no-build', self.out)
                self.assertIn('>> restored version.txt as it was before the run', self.out)
                # Stopped before the bucket: no describe, no read, no write.
                self.assertEqual(self.calls(), [['storage', '--help']] + ([] if args else [LISTED]))  # a bumped build lists bin/
                self.assertEqual(((self.root / META).read_bytes(), self.gen(META)), (before, gen))
                self.assertFalse((self.root / BIN_OBJ).exists())

    def test_build_stamped_with_the_published_version_publishes(self):
        (self.build / 'interns_commander.bin').unlink()
        self.seed(META, {'harness-pro': {'version': '0.1.25'}, 'commander': {'version': '1.2.2'}})
        self.recorded()
        self.assertEqual(self.run_upload(default=()), 0, self.out)
        self.assertIn(f'fake idf.py: built {VER}', self.out)
        self.assert_commander(self.manifest())
        self.assertEqual((self.root / BIN_OBJ).read_bytes(), IMAGE)

    # A run that stops after writing version.txt puts back the bytes it found (#5110), not the published version it
    # bumped from: a stale 1.2.2 with 1.2.3 out came back as 1.2.3, and a missing newline or a CRLF changed too.
    def assert_stopped_build_restores(self, before, **hooks):
        (self.build / 'interns_commander.bin').unlink()
        if before is None:
            (self.fw / 'version.txt').unlink()
        else:
            (self.fw / 'version.txt').write_bytes(before)
        self.commit()
        self.seed(META, {'harness-pro': {'version': '0.1.25'}, 'commander': {'version': VER}})
        meta, gen = (self.root / META).read_bytes(), self.gen(META)
        self.assertNotEqual(self.run_upload(default=(), **hooks), 0, self.out)
        self.assertIn(f'>> version: {VER} -> 1.2.4', self.out)
        self.assertEqual(len(self.idf_log.read_text().splitlines()), 1, self.out)   # stopped in or after the build
        if before is None:
            self.assertFalse((self.fw / 'version.txt').exists(), self.out)
        else:
            self.assertEqual((self.fw / 'version.txt').read_bytes(), before, self.out)
        self.assertEqual(self.calls(), [['storage', '--help'], LISTED])
        self.assertEqual(((self.root / META).read_bytes(), self.gen(META)), (meta, gen))

    def test_failed_build_restores_version_txt_bytes(self):
        for before in (b'1.2.2', b'1.2.2\r\n'):
            with self.subTest(before=before):
                self.setUp()
                self.assert_stopped_build_restores(before, FAKE_BUILD_VERSION='0.0.94-habitat')
                self.assertIn('>> restored version.txt as it was before the run (release did not complete)', self.out)

    def test_interrupted_build_restores_version_txt_bytes(self):
        self.assert_stopped_build_restores(b'1.2.2', FAKE_BUILD_SIGNAL='INT')
        self.assertNotIn('fake idf.py: built', self.out)
        self.assertIn('>> restored version.txt as it was before the run (release did not complete)', self.out)

    def test_failed_build_removes_a_version_txt_it_created(self):
        self.assert_stopped_build_restores(None, FAKE_BUILD_VERSION='0.0.94-habitat')
        self.assertIn('>> removed version.txt, which the run created (release did not complete)', self.out)

    # cleanup() acts only on what the run set, never on its names exported in the shell that starts the release:
    # VER_SAVED=absent removed version.txt on a stop in step 1, a temp file name deleted that file, and DONE=1 (once
    # PUBLISHED=1) kept a failed build's version.txt.
    def test_cleanup_takes_nothing_from_the_environment(self):
        with self.subTest('stop in step 1'):
            other = self.tmp / 'not-the-runs'
            other.write_text('kept\n')
            names = {n: str(other) for n in ('VER_SNAP', 'SRC', 'DST', 'REMOTE_BIN', 'DESCRIBE_ERR', 'BUILD_LOG')}
            self.assertNotEqual(self.run_upload(VER_SAVED='absent', **names), 0, self.out)   # no manifest
            self.assertIn('curl failed', self.out)
            self.assertTrue((self.fw / 'version.txt').exists(), self.out)
            self.assertTrue(other.exists(), self.out)
        with self.subTest('failed build'):
            self.setUp()
            self.assert_stopped_build_restores(b'1.2.2', FAKE_BUILD_VERSION='0.0.94-habitat', DONE='1')

    # A run that never changed version.txt does not write it, not even to put it back. A read-only one stopped the run
    # at the bump, then the put-back failed too and, under set -e, ended cleanup() with its snapshot left behind; an
    # absent one in a read-only folder was "removed, which the run created".
    def test_version_txt_the_run_could_not_write_is_left_alone(self):
        if os.geteuid() == 0:
            self.skipTest('root writes read-only files')
        for before in (b'1.2.2\n', None):
            with self.subTest(before=before):
                self.setUp()
                ver_file = self.fw / 'version.txt'
                if before is None:
                    ver_file.unlink()
                else:
                    ver_file.write_bytes(before)
                self.commit()
                locked = self.fw if before is None else ver_file
                locked.chmod(0o444 if locked == ver_file else 0o555)
                self.addCleanup(locked.chmod, 0o755)
                self.seed(META, {'harness-pro': {'version': '0.1.25'}, 'commander': {'version': '1.2.2'}})
                self.assertNotEqual(self.run_upload(), 0, self.out)
                self.assertIn('version.txt: Permission denied', self.out)
                self.assertNotIn('restored version.txt', self.out)
                self.assertNotIn('removed version.txt', self.out)
                self.assertEqual(self.calls(), [['storage', '--help']])

    # A RELEASE ONLY GOES UP (#5075). A version that is not strictly higher than the published one stops in step 1,
    # built or --no-build: before version.txt is written, before the build and before any bucket call. A rollback
    # is the older code published under a higher version; no flag skips the check.
    def assert_not_higher_stops(self, published, args):
        with self.subTest(published=published, args=args):
            self.setUp()
            (self.fw / 'version.txt').write_text('1.2.2\n')
            self.seed(META, {'harness-pro': {'version': '0.1.25'}, 'commander': {'version': published}})
            before, gen = (self.root / META).read_bytes(), self.gen(META)
            self.assertNotEqual(self.run_upload(*args), 0, self.out)
            self.assertIn(f'abort: version {args[-1]} is not higher than the published {published}', self.out)
            self.assertIn('to roll back, publish the older code under a higher version', self.out)
            self.assertNotIn('Traceback', self.out)
            self.assertNotIn('restored version.txt', self.out)   # never written, so nothing to put back
            self.assertEqual((self.fw / 'version.txt').read_text(), '1.2.2\n')
            self.assertNotIn('fake idf.py: built', self.out)
            self.assertEqual(self.idf_log.read_text(), '')
            self.assertEqual(self.calls(), [['storage', '--help']])
            self.assertEqual(((self.root / META).read_bytes(), self.gen(META)), (before, gen))
            self.assertFalse((self.root / BIN_OBJ).exists())

    def test_lower_version_stops(self):
        for args in (('1.0.0',), ('--no-build', '1.0.0')):
            self.assert_not_higher_stops('1.2.2', args)

    # The published version given again (what --no-bump did): devices already on it would never take the image.
    def test_published_version_given_again_stops(self):
        for args in ((VER,), ('--no-build', VER)):
            self.assert_not_higher_stops(VER, args)

    # Compared as numbers: as strings 1.2.3 sorts after 1.2.10, but it is the lower version.
    def test_versions_compare_as_numbers(self):
        for args in ((VER,), ('--no-build', VER)):
            self.assert_not_higher_stops('1.2.10', args)

    # Higher in its first differing part is higher, whatever the parts after it: a higher minor over a higher
    # patch (an explicit 0.2.0 over 0.1.9, or the bump from 0.1.99 to 0.2.1), and a part of two digits (1.1.10).
    def test_higher_version_with_a_lower_later_part_publishes(self):
        for published in ('1.1.9', '1.1.10', '0.9.9'):
            for args in ((VER,), ('--no-build', VER)):
                with self.subTest(published=published, args=args):
                    self.setUp()
                    self.seed(META, {'harness-pro': {'version': '0.1.25'}, 'commander': {'version': published}})
                    self.recorded()
                    self.assertEqual(self.run_upload(*args), 0, self.out)
                    self.assertIn(f'>> current published version (from metadata.json): {published}', self.out)
                    self.assert_commander(self.manifest())
                    self.assertEqual(self.manifest()['harness-pro'], {'version': '0.1.25'})

    # --no-bump is gone: it stops as an unknown flag, before gcloud is called at all.
    def test_no_bump_is_an_unknown_flag(self):
        (self.fw / 'version.txt').write_text(f'{VER}\n')
        self.seed(META, {'harness-pro': {'version': '0.1.25'}, 'commander': {'version': VER}})
        before, gen = (self.root / META).read_bytes(), self.gen(META)
        self.assertNotEqual(self.run_upload('--no-bump'), 0, self.out)
        self.assertIn("error: unknown flag '--no-bump'", self.out)
        self.assertEqual(self.calls(), [])
        self.assertEqual(self.idf_log.read_text(), '')
        self.assertEqual(((self.root / META).read_bytes(), self.gen(META)), (before, gen))
        self.assertFalse((self.root / BIN_OBJ).exists())

    # Only a key's first release leaves version.txt alone: no commander entry yet, and the explicit version is the
    # one version.txt holds. The build stamps it, unless a PROJECT_VER cached in the build dir beats it.
    def test_first_release_of_version_txt_publishes(self):
        (self.build / 'interns_commander.bin').unlink()
        (self.fw / 'version.txt').write_text(f'{VER}\n')
        self.commit()
        self.seed(META, {'harness-pro': {'version': '0.1.25'}})
        self.recorded()
        self.assertEqual(self.run_upload(VER), 0, self.out)
        self.assertIn('no commander entry', self.out)
        self.assertIn(f'>> version: {VER} (unchanged)', self.out)
        self.assertIn(f'fake idf.py: built {VER}', self.out)
        self.assert_commander(self.manifest())
        self.assertEqual((self.root / BIN_OBJ).read_bytes(), IMAGE)

    def test_first_release_with_a_cached_version_names_the_cache(self):
        (self.build / 'interns_commander.bin').unlink()
        (self.fw / 'version.txt').write_text(f'{VER}\n')
        self.commit()
        self.seed(META, {'harness-pro': {'version': '0.1.25'}})
        before, gen = (self.root / META).read_bytes(), self.gen(META)
        self.assertNotEqual(self.run_upload(VER, FAKE_BUILD_VERSION='0.0.94-habitat'), 0, self.out)
        self.assertIn('app version 0.0.94-habitat', self.out)
        self.assertIn(f'{VER} is being published', self.out)
        self.assertIn('PROJECT_VER in its CMake cache', self.out)
        self.assertIn('fullclean', self.out)
        self.assertNotIn('version.txt, which holds', self.out)   # version.txt holds the right version
        self.assertNotIn('--no-build', self.out)
        self.assertEqual(self.calls(), [['storage', '--help']])
        self.assertEqual(((self.root / META).read_bytes(), self.gen(META)), (before, gen))
        self.assertFalse((self.root / BIN_OBJ).exists())


if __name__ == '__main__':
    unittest.main()

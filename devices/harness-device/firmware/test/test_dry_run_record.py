"""devices/firmware-release/dry_run_record.py on its own (#5524): the release lock, the record's write and its times.

Both boards' release tools run it; their own tests (test_upload_dry_run.py, the Pro's test_upload_checks.sh) drive it
through them. Here it runs against a temp git repository and a temp XDG_STATE_HOME, never this checkout or the real
~/.local/state. It sits with repoint.py's tests, where CI's firmware-checks runs every test_*.py.
"""
import importlib.util
import io
import json
import os
import subprocess
import sys
import tempfile
import time
import unittest
from unittest import mock
from pathlib import Path

HELPER = Path(__file__).resolve().parents[3] / 'firmware-release' / 'dry_run_record.py'
SHA = 'a' * 64
# No git config of this machine's reaches the temp repository.
GIT_ENV = {'GIT_CONFIG_GLOBAL': os.devnull, 'GIT_CONFIG_NOSYSTEM': '1', 'GIT_AUTHOR_NAME': 't',
           'GIT_AUTHOR_EMAIL': 't@t', 'GIT_COMMITTER_NAME': 't', 'GIT_COMMITTER_EMAIL': 't@t'}


def dead_pid():
    """A pid whose process has exited and been reaped."""
    p = subprocess.Popen([sys.executable, '-c', ''])
    p.wait()
    return p.pid


class DryRunRecord(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix='harness-dryrun-')
        self.addCleanup(tmp.cleanup)
        self.tmp = Path(tmp.name)
        self.repo = self.tmp / 'repo'
        self.repo.mkdir()
        self.env = {**os.environ, **GIT_ENV, 'XDG_STATE_HOME': str(self.tmp / 'state')}
        self.folder = self.tmp / 'state/harness/firmware-dryrun'
        self.lockdir = self.folder / 'circle.lock'
        self.git('init', '-q', '--template=')
        self.git('commit', '-q', '--no-verify', '--allow-empty', '-m', 'first')
        # The helper, loaded as a module, works in the temp repository.
        spec = importlib.util.spec_from_file_location('dry_run_record_under_test', HELPER)
        self.helper = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.helper)
        self.helper.REPO = str(self.repo)
        # Its own lines (the record written) stay out of the test's output.
        quiet = mock.patch('sys.stdout', new_callable=io.StringIO)
        quiet.start()
        self.addCleanup(quiet.stop)
        old = os.environ.copy()
        self.addCleanup(lambda: (os.environ.clear(), os.environ.update(old)))
        os.environ.update(self.env)

    def git(self, *args, **env):
        return subprocess.run(['git', '-C', str(self.repo), *args], check=True, capture_output=True, text=True,
                              env={**os.environ, **GIT_ENV, **env}).stdout.strip()

    def refused(self, call, *args):
        with self.assertRaises(SystemExit) as stop:
            call(*args)
        return str(stop.exception.code)

    def cli(self, *args):
        """The helper as the tools run it, from a copy inside the temp repository (it works in its own checkout)."""
        copy = self.repo / 'dry_run_record.py'
        if not copy.exists():
            copy.write_bytes(HELPER.read_bytes())
        return subprocess.run([sys.executable, '-I', str(copy), *args], env=self.env, capture_output=True, text=True)

    def leftovers(self):
        return sorted(p.name for p in self.folder.iterdir()) if self.folder.exists() else []

    # THE RELEASE LOCK. A run that builds or publishes holds it to its exit.
    def test_a_lock_held_by_a_live_process_is_refused(self):
        live = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)'])
        self.addCleanup(live.wait)
        self.addCleanup(live.kill)
        self.assertEqual(self.cli('lock', 'circle', str(live.pid)).returncode, 0)
        r = self.cli('lock', 'circle', '4242')
        self.assertEqual(r.returncode, 1, r.stderr)
        self.assertIn(f'refused: another release of circle is running (pid {live.pid}; lock {self.lockdir}). '
                      'If no release is running, remove that folder.', r.stderr)
        self.assertEqual((self.lockdir / 'pid').read_text(), str(live.pid))
        # Given back only by the pid that holds it.
        self.cli('unlock', 'circle', '4242')
        self.assertTrue(self.lockdir.exists())
        self.cli('unlock', 'circle', str(live.pid))
        self.assertEqual(self.leftovers(), [])

    def test_a_lock_whose_holder_is_gone_is_taken_over(self):
        gone = dead_pid()
        self.assertEqual(self.cli('lock', 'circle', str(gone)).returncode, 0)
        r = self.cli('lock', 'circle', '4242')
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual((self.lockdir / 'pid').read_text(), '4242')
        self.assertEqual(self.leftovers(), ['circle.lock'])
        self.cli('unlock', 'circle', '4242')
        self.assertEqual(self.leftovers(), [])

    def test_a_takeover_that_loses_the_race_puts_the_winners_lock_back_and_refuses(self):
        # The holder is gone; between this run's read of its pid and its rename, another run takes the lock over
        # (its own pid in it). This run must not remove the winner's lock.
        self.helper.lock('circle', dead_pid())
        winner = str(os.getpid())

        def gone_but_taken_over(pid):
            (self.lockdir / 'pid').write_text(winner)
            return False
        self.helper.alive = gone_but_taken_over
        why = self.refused(self.helper.lock, 'circle', 4242)
        self.assertIn(f'refused: another release of circle is running (lock {self.lockdir})', why)
        self.assertEqual((self.lockdir / 'pid').read_text(), winner)
        self.assertEqual(self.leftovers(), ['circle.lock'])

    def test_a_lock_that_cannot_be_put_back_is_named_for_a_person_to_clear(self):
        # As above, and a third run's mkdir makes the lock again before the winner's goes back: the winner's lock is
        # left aside, and the refusal names where, so a person can clear it.
        self.helper.lock('circle', dead_pid())
        winner = str(os.getpid())
        aside = Path(f'{self.lockdir}.gone.4242')
        holder_of = self.helper.holder_of

        def gone_but_taken_over(pid):
            (self.lockdir / 'pid').write_text(winner)
            return False

        def third_run_starts(path):
            if Path(path) == aside and not self.lockdir.exists():
                self.lockdir.mkdir()
                (self.lockdir / 'pid').write_text('4343')
            return holder_of(path)
        self.helper.alive = gone_but_taken_over
        self.helper.holder_of = third_run_starts
        why = self.refused(self.helper.lock, 'circle', 4242)
        self.assertIn(f'refused: another release of circle took its lock over meanwhile, and that lock could not be put '
                      f'back: it is at {aside}. If no release of circle is running, remove {aside} and {self.lockdir}.',
                      why)
        self.assertEqual((aside / 'pid').read_text(), winner)
        self.assertEqual(self.leftovers(), ['circle.lock', 'circle.lock.gone.4242'])

    # A CLEAN TREE: before the build, and again after it, so an edit made while it built is never in a record.
    def test_a_change_during_the_build_is_refused_but_the_file_the_tool_bumps(self):
        (self.repo / 'version.txt').write_text('1.2.2\n')
        (self.repo / 'main.c').write_text('int x;\n')
        self.git('add', '-A')
        self.git('commit', '-q', '--no-verify', '-m', 'tree')
        self.helper.built()
        # The tool's own bump is spared, by any spelling of its path.
        (self.repo / 'version.txt').write_text('1.2.3\n')
        self.helper.built(str(self.repo / 'sub/../version.txt'))
        why = self.refused(self.helper.built)
        self.assertIn('refused: the tree changed during the build: it has 1 uncommitted change(s) (version.txt)', why)
        (self.repo / 'main.c').write_text('int y;\n')
        why = self.refused(self.helper.built, str(self.repo / 'version.txt'))
        self.assertIn('refused: the tree changed during the build: it has 1 uncommitted change(s) (main.c), which the '
                      'image may hold; nothing is recorded or published. Commit or stash them, then dry-run and publish.',
                      why)

    # ESP-IDF 5.5.4 ONLY, by its own tools/cmake/version.cmake.
    def fake_idf(self, *version, export=True):
        idf = self.tmp / ('idf-' + '.'.join(map(str, version)))
        (idf / 'tools/cmake').mkdir(parents=True)
        if export:
            (idf / 'export.sh').write_text('# a fake ESP-IDF\n')
        if version:
            (idf / 'tools/cmake/version.cmake').write_text(
                ''.join(f'set(IDF_VERSION_{part} {n})\n' for part, n in zip(('MAJOR', 'MINOR', 'PATCH'), version))
                + 'set(ENV{IDF_VERSION} "${IDF_VERSION_MAJOR}.${IDF_VERSION_MINOR}.${IDF_VERSION_PATCH}")\n')
        return str(idf)

    def test_esp_idf_5_5_4_builds(self):
        r = self.cli('idf', self.fake_idf(5, 5, 4))
        self.assertEqual((r.returncode, r.stderr), (0, ''))

    def test_another_esp_idf_is_refused(self):
        for version in ((5, 5, 3), (5, 4, 4), (6, 0, 0), (5, 5, 40)):
            with self.subTest(version=version):
                idf = self.fake_idf(*version)
                r = self.cli('idf', idf)
                self.assertEqual(r.returncode, 1, r.stderr)
                self.assertIn(f"refused: the ESP-IDF at {idf} is {'.'.join(map(str, version))}, not 5.5.4. One commit "
                              'builds one image only with one toolchain: install 5.5.4 there (or set IDF_DIR), or pass '
                              '--no-build.', r.stderr)

    def test_an_esp_idf_with_no_export_or_no_version_is_refused(self):
        idf = self.fake_idf(5, 5, 4, export=False)
        r = self.cli('idf', idf)
        self.assertEqual(r.returncode, 1, r.stderr)
        self.assertIn(f'refused: no ESP-IDF 5.5.4 at {idf}: {idf}/export.sh is missing. Install it there (or set '
                      'IDF_DIR), or pass --no-build.', r.stderr)
        idf = self.fake_idf()
        r = self.cli('idf', idf)
        self.assertEqual(r.returncode, 1, r.stderr)
        self.assertIn(f'refused: no ESP-IDF version in {idf}/tools/cmake/version.cmake. Install ESP-IDF 5.5.4 at {idf} '
                      '(or set IDF_DIR), or pass --no-build.', r.stderr)

    # THE RECORD: of the commit and the time the lock was taken, before the build.
    def test_the_record_keeps_the_commit_and_time_of_the_lock_not_of_the_write(self):
        before = int(time.time())
        first = self.git('rev-parse', 'HEAD')
        self.helper.lock('circle', 4242)
        # A commit during the build: HEAD moves after the lock.
        self.git('commit', '-q', '--no-verify', '--allow-empty', '-m', 'during the build',
                 GIT_COMMITTER_DATE=f'@{before + 100} +0000')
        self.helper.write('circle', 4242, '1.2.3', SHA)
        record = json.loads((self.folder / 'circle.json').read_text())
        self.assertEqual(record['commit'], first)
        self.assertLessEqual(record['at'], int(time.time()))
        self.assertGreaterEqual(record['at'], before)
        # So the publish, at the new HEAD, refuses it.
        why = self.refused(self.helper.check, 'circle', '1.2.3', SHA)
        self.assertIn(f'the recorded build dry run is circle 1.2.3 at commit {first[:12]}', why)

    def test_a_write_without_the_lock_is_refused(self):
        why = self.refused(self.helper.write, 'circle', 4242, '1.2.3', SHA)
        self.assertIn(f"refused: this run does not hold the release lock {self.lockdir}", why)
        self.helper.lock('circle', 1)
        why = self.refused(self.helper.write, 'circle', 4242, '1.2.3', SHA)
        self.assertIn(f"refused: this run does not hold the release lock {self.lockdir}", why)
        self.assertFalse((self.folder / 'circle.json').exists())

    def test_the_write_is_atomic(self):
        self.helper.lock('circle', 4242)
        self.helper.write('circle', 4242, '1.2.3', SHA)
        path = self.folder / 'circle.json'
        whole = path.read_bytes()
        self.assertEqual(json.loads(whole)['sha256'], SHA)
        # A write that fails halfway leaves the record as it was, and no temp file.
        def half(record, f):
            f.write('{"board": "circ')
            raise OSError(28, 'No space left on device')
        with mock.patch.object(self.helper.json, 'dump', half), self.assertRaises(OSError):
            self.helper.write('circle', 4242, '1.2.4', 'b' * 64)
        self.assertEqual(path.read_bytes(), whole)
        self.assertEqual(self.leftovers(), ['circle.json', 'circle.lock'])

    # WHEN HEAD LAST MOVED: its newest reflog entry, else the commit's own time.
    def test_checkout_time_is_the_reflog_entry_not_the_commit(self):
        self.git('commit', '-q', '--no-verify', '--allow-empty', '-m', 'old', GIT_COMMITTER_DATE='@1700000000 +0000')
        self.git('checkout', '-q', '--detach', 'HEAD', GIT_COMMITTER_DATE='@1800000000 +0000')
        self.assertEqual(self.helper.checkout_time(), 1800000000)

    def test_checkout_time_with_no_reflog_is_the_commit_time(self):
        self.git('config', 'core.logAllRefUpdates', 'false')
        (self.repo / '.git/logs').rename(self.tmp / 'no-logs')
        self.git('commit', '-q', '--no-verify', '--allow-empty', '-m', 'old', GIT_COMMITTER_DATE='@1700000000 +0000')
        self.assertEqual(self.git('reflog', '-n', '1'), '')
        self.assertEqual(self.helper.checkout_time(), 1700000000)


if __name__ == '__main__':
    unittest.main()

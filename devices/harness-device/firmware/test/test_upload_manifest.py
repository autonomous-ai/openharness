"""`make upload-circle` publishes against a fake bucket: merge, generation and image checks (#5051).

scripts/upload-firmware.sh runs with --no-build and an explicit version (or bumping the published one,
as `make upload-circle ARGS=--no-build` does), or with a fake `idf.py` build, from a temp copy of the
firmware dir committed to a git repository of its own (so the tracked version.txt is never written), with a fake
`gcloud` first on PATH and the published version read by curl from a file:// URL. A publish needs its build dry run
first (#5524), whose record goes to a temp XDG_STATE_HOME. Nothing touches a real bucket, the network, ESP-IDF or the
real ~/.local/state.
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
import time
import unittest

FIRMWARE = Path(__file__).resolve().parent.parent
SCRIPT = Path(os.environ.get('UPLOAD_SCRIPT', str(FIRMWARE / 'scripts/upload-firmware.sh')))
META = 'harness/esp32/ota/metadata.json'
VER = '1.2.3'
BIN_OBJ = f'harness/esp32/bin/{VER}.bin'


def app_image(version):
    """An image whose esp_app_desc_t says `version`: 24-byte image header + 8-byte segment header, then the
    description (magic 0xABCD5432, secure_version, reserved, version[32], project_name[32])."""
    desc = (struct.pack('<IIII', 0xABCD5432, 0, 0, 0) + version.encode().ljust(32, b'\0')
            + b'interns_commander'.ljust(32, b'\0'))
    return b'\xe9' + bytes(0x1f) + desc + b'fake commander image\x00' * 64


IMAGE = app_image(VER)
NO_DESC_IMAGE = b'\xe9fake commander image\x00' * 64   # no app description at 0x20
NOCACHE = '--cache-control=no-cache, no-store, must-revalidate'
# A build bumps from the highest image in the dial's bin/ too (#5361): the one bucket call a build makes before it.
LISTED = ['storage', 'ls', 'gs://fake/harness/esp32/bin/']

# The fake gcloud: objects live under FAKE_GCS_ROOT (so curl can read them over file://), generations
# and upload headers in FAKE_GCS_STATE, every call is appended to FAKE_GCS_LOG.
FAKE_GCLOUD = r'''
import json, os, sys, urllib.parse
root, state_path, log = os.environ['FAKE_GCS_ROOT'], os.environ['FAKE_GCS_STATE'], os.environ['FAKE_GCS_LOG']
args = sys.argv[1:]
with open(log, 'a') as f:
    f.write(json.dumps(args) + '\n')
state = json.load(open(state_path))

def save():
    json.dump(state, open(state_path, 'w'))

def obj(url):
    assert url.startswith('gs://fake/'), url
    path, _, gen = url[len('gs://fake/'):].partition('#')
    return path, gen

def die(msg):
    sys.stderr.write(msg + '\n')
    sys.exit(1)

if args in (['--help'], ['storage', '--help']):
    sys.exit(0)
rest = args[3:] if args[:3] == ['storage', 'objects', 'describe'] else args[2:]
flags = [a for a in rest if a.startswith('--')]
pos = [a for a in rest if not a.startswith('--')]
if args[:3] == ['storage', 'objects', 'describe']:
    assert flags in (['--format=value(generation)'], ['--format=json']), flags
    path, _ = obj(pos[0])
    if path == os.environ.get('FAKE_FAIL_DESCRIBE'):
        die(os.environ.get('FAKE_DESCRIBE_ERROR') or
            'ERROR: (gcloud.storage.objects.describe) HTTPError 403: caller does not have storage.objects.get access')
    gen = state['gens'].get(path)
    if gen is None and path == os.environ.get('FAKE_RACE_AFTER_DESCRIBE'):
        # Someone else uploads this object right after we saw it missing: FAKE_RACE_CONTENT names their bytes' file.
        os.makedirs(os.path.dirname(os.path.join(root, path)), exist_ok=True)
        racer = os.environ.get('FAKE_RACE_CONTENT')
        with open(os.path.join(root, path), 'wb') as f:
            f.write(open(racer, 'rb').read() if racer else b'racer image')
        state['counter'] += 1
        state['gens'][path] = state['counter']
        save()
    if gen is None:
        # gcloud names the object as its request URL does, '/' as %2F (googlecloudsdk api_lib/storage/errors.py).
        die('ERROR: (gcloud.storage.objects.describe) gs://fake/%s not found: 404.' % urllib.parse.quote(path, safe=''))
    if flags == ['--format=json']:
        # How scripts/gcs_put_once.py describes an object it would upload (#5413).
        print(json.dumps({'generation': str(state['gens'][path]), 'size': os.path.getsize(os.path.join(root, path))}))
        sys.exit(0)
    print(os.environ.get('FAKE_DESCRIBE_STDOUT', gen))
    sys.stderr.write(os.environ.get('FAKE_DESCRIBE_STDERR', ''))
    sys.exit(0)
if args[:2] == ['storage', 'cat'] and len(pos) == 1 and not flags:
    path, gen = obj(pos[0])
    if state['gens'].get(path) is None or (gen and int(gen) != state['gens'][path]):
        die('ERROR: (gcloud.storage.cat) The following URLs matched no objects or files: %s' % pos[0])
    with open(os.path.join(root, path), 'rb') as f:
        sys.stdout.buffer.write(f.read())
    sys.exit(0)
if args[:2] == ['storage', 'ls'] and len(pos) == 1 and not flags:
    # The images published in a folder, for the next version (#5361).
    path, _ = obj(pos[0])
    found = sorted(p for p in state['gens'] if p.startswith(path))
    if not found:
        die('ERROR: (gcloud.storage.ls) One or more URLs matched no objects.')
    print('\n'.join('gs://fake/' + p for p in found))
    sys.exit(0)
if args[:2] == ['storage', 'cp'] and len(pos) == 2:
    src, dst = pos
    if src.startswith('gs://'):
        path, gen = obj(src)
        if path == os.environ.get('FAKE_FAIL_READ'):
            die('ERROR: (gcloud.storage.cp) HTTPError 503: backend error')
        cur = state['gens'].get(path)
        if cur is None or (gen and int(gen) != cur):
            die('ERROR: (gcloud.storage.cp) The following URLs matched no objects or files: %s' % src)
        with open(os.path.join(root, path), 'rb') as f:
            data = f.read()
        with open(dst, 'wb') as f:
            f.write(data)
        if path == os.environ.get('FAKE_BUMP_AFTER_READ'):
            # Another board publishes right after our read, once: on read FAKE_BUMP_AT (the first by default), it sets
            # FAKE_BUMP_KEY ("racer" by default) beside what is there.
            state['reads'] = state.get('reads', 0) + 1
            if state['reads'] == int(os.environ.get('FAKE_BUMP_AT', '1')):
                other = json.loads(data)
                other[os.environ.get('FAKE_BUMP_KEY', 'racer')] = {'version': '9.9.9'}
                with open(os.path.join(root, path), 'w') as f:
                    json.dump(other, f)
                state['gens'][path] = cur + 1000
            save()
        sys.exit(0)
    path, _ = obj(dst)
    cur = state['gens'].get(path)
    if '--no-clobber' in flags and any(fl.startswith('--if-generation-match=') for fl in flags):
        die('ERROR: (gcloud.storage.cp) Cannot specify both generation precondition and no-clobber.')
    if '--no-clobber' in flags and cur is not None:
        sys.stderr.write('Skipping existing destination item (no-clobber): %s\n' % dst)
        sys.exit(0)
    for fl in flags:
        if fl.startswith('--if-generation-match=') and int(fl.split('=', 1)[1]) != (cur or 0):
            die('ERROR: (gcloud.storage.cp) HTTPError 412: At least one of the pre-conditions you specified did not hold.')
    full = os.path.join(root, path)
    os.makedirs(os.path.dirname(full), exist_ok=True)
    with open(src, 'rb') as f:
        data = f.read()
    with open(full, 'wb') as f:
        f.write(data)
    state['counter'] += 1
    state['gens'][path] = state['counter']
    state['headers'][path] = sorted(fl for fl in flags if fl.startswith(('--content-type', '--cache-control')))
    save()
    sys.exit(0)
die('fake gcloud: unsupported call %r' % (args,))
'''

def destination(call):
    """A `storage cp` call's destination, its flags before or after it (scripts/gcs_put_once.py puts them last)."""
    if call[:2] != ['storage', 'cp']:
        return None
    operands = [a for a in call[2:] if not a.startswith('--')]
    return operands[1] if len(operands) == 2 else None


MKTEMP_SHIM = r'''
import os, sys, tempfile
assert sys.argv[1:] == [], sys.argv
fd, path = tempfile.mkstemp(prefix='tmp.', dir=os.environ['FAKE_SCRATCH'])
os.close(fd)
print(path)
'''


# The fake idf.py: `-C <dir> -B <build dir> ... build` writes <build dir>/interns_commander.bin stamped with
# FAKE_BUILD_VERSION, or else the version.txt in <dir> (what a real build stamps); `fullclean` does nothing. A build is
# reproducible, as a real one is (#5524): the same version, the same bytes, unless FAKE_BUILD_NONCE adds its own.
# Every call is appended to FAKE_IDF_LOG. FAKE_BUILD_SIGNAL=INT is a Ctrl-C mid-build: SIGINT to the whole process
# group (the script, this build and its tee), as a terminal sends it; run_upload starts each run in its own group.
FAKE_IDF = r"""
import json, os, signal, struct, sys
args = sys.argv[1:]
with open(os.environ['FAKE_IDF_LOG'], 'a') as f:
    f.write(json.dumps(args) + '\n')
src, build = args[args.index('-C') + 1], args[args.index('-B') + 1]
if args[-1] != 'build':
    sys.exit(0)
if os.environ.get('FAKE_BUILD_SIGNAL'):
    os.killpg(os.getpgid(0), getattr(signal, 'SIG' + os.environ['FAKE_BUILD_SIGNAL']))
version = os.environ.get('FAKE_BUILD_VERSION') or open(os.path.join(src, 'version.txt')).read().strip()
desc = (struct.pack('<IIII', 0xABCD5432, 0, 0, 0) + version.encode().ljust(32, b'\0')
        + b'interns_commander'.ljust(32, b'\0'))
os.makedirs(build, exist_ok=True)
with open(os.path.join(build, 'interns_commander.bin'), 'wb') as f:
    f.write(b'\xe9' + bytes(0x1f) + desc + b'fake commander image\x00' * 64
            + os.environ.get('FAKE_BUILD_NONCE', '').encode())
print('fake idf.py: built %s' % version)
"""


# No git config of this machine's reaches the temp trees.
GIT_ENV = {'GIT_CONFIG_GLOBAL': os.devnull, 'GIT_CONFIG_NOSYSTEM': '1', 'GIT_AUTHOR_NAME': 't',
           'GIT_AUTHOR_EMAIL': 't@t', 'GIT_COMMITTER_NAME': 't', 'GIT_COMMITTER_EMAIL': 't@t'}


def git(repo, *args, **env):
    return subprocess.run(['git', '-C', str(repo), *args], check=True, capture_output=True, text=True,
                          env={**os.environ, **GIT_ENV, **env}).stdout.strip()


class UploadCircle(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        # The tree every test starts from, committed to a git repository of its own once (a publish needs a clean,
        # committed tree, #5524), and copied, repository and all, by each setUp.
        cls.template = Path(tempfile.mkdtemp(prefix='harness-upload-tree-'))
        cls.addClassCleanup(shutil.rmtree, cls.template)
        # Laid out as the checkout is, so the tool finds the helper both boards' tools share (#5361).
        fw = cls.template / 'devices/harness-device/firmware'
        (fw / 'scripts').mkdir(parents=True)
        shutil.copy(SCRIPT, fw / 'scripts/upload-firmware.sh')
        (cls.template / 'devices/firmware-release').mkdir()
        shutil.copy(FIRMWARE.parents[1] / 'firmware-release/repoint.py', cls.template / 'devices/firmware-release/repoint.py')
        # And the dry run record (#5524), beside it.
        shutil.copy(FIRMWARE.parents[1] / 'firmware-release/dry_run_record.py',
                    cls.template / 'devices/firmware-release/dry_run_record.py')
        # And the one check before each versioned upload (#5413), at the repository's root.
        (cls.template / 'scripts').mkdir()
        shutil.copy(FIRMWARE.parents[2] / 'scripts/gcs_put_once.py', cls.template / 'scripts/gcs_put_once.py')
        shutil.copy(FIRMWARE.parents[2] / 'scripts/gcs_manifest.py', cls.template / 'scripts/gcs_manifest.py')
        shutil.copy(FIRMWARE / 'version.txt', fw / 'version.txt')
        shutil.copy(FIRMWARE / '.gitignore', fw / '.gitignore')
        # Only the copies are the tree; the bucket, the logs and the build folder beside them are not.
        (cls.template / '.gitignore').write_text('/*\n!/devices/\n!/scripts/\n')
        # No sample hooks, and the objects packed: every setUp copies the repository, so it holds few files.
        git(cls.template, 'init', '-q', '--template=')
        git(cls.template, 'add', '-A')
        git(cls.template, 'commit', '-q', '--no-verify', '-m', 'tree')
        git(cls.template, 'gc', '-q')

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix='harness-upload-'))
        self.addCleanup(shutil.rmtree, self.tmp)
        shutil.copytree(self.template, self.tmp, symlinks=True, dirs_exist_ok=True)
        self.fw = self.tmp / 'devices/harness-device/firmware'
        self.build = self.tmp / 'build'
        self.build.mkdir()
        (self.build / 'interns_commander.bin').write_bytes(IMAGE)
        self.root = self.tmp / 'bucket'
        self.root.mkdir()
        self.state = self.tmp / 'state.json'
        self.state.write_text(json.dumps({'counter': 100, 'gens': {}, 'headers': {}}))
        self.log = self.tmp / 'gcloud.log'
        self.log.write_text('')
        self.idf_log = self.tmp / 'idf.log'
        self.idf_log.write_text('')
        # Every file the script's mktemp makes lands here and must be gone after a run. A shim, not TMPDIR:
        # macOS mktemp does not honour TMPDIR.
        self.scratch = self.tmp / 'scratch'
        self.scratch.mkdir()
        bindir = self.tmp / 'bin'
        bindir.mkdir()
        gcloud = bindir / 'gcloud'
        gcloud.write_text('#!' + sys.executable + ' -I\n' + FAKE_GCLOUD)
        gcloud.chmod(0o755)
        mktemp = bindir / 'mktemp'
        mktemp.write_text('#!' + sys.executable + ' -I\n' + MKTEMP_SHIM)
        mktemp.chmod(0o755)
        idf = bindir / 'idf.py'
        idf.write_text('#!' + sys.executable + ' -I\n' + FAKE_IDF)
        idf.chmod(0o755)
        self.env = {k: v for k, v in os.environ.items()
                    if k not in ('GCS_PATH', 'METADATA_PATH', 'OTA_KEY', 'BUILD_DIR', 'GCS_BUCKET', 'GCS_PUBLIC_BASE_URL')}
        # The dry run records and the release lock under a temp XDG_STATE_HOME; no ESP-IDF (the fake idf.py builds).
        self.state_home = self.tmp / 'xdg-state'
        self.record = self.state_home / 'harness/firmware-dryrun/circle.json'
        self.env.update(PATH=f'{bindir}{os.pathsep}{os.environ["PATH"]}', GCS_BUCKET='fake',
                        GCS_PUBLIC_BASE_URL=self.root.as_uri(), BUILD_DIR=str(self.build), FAKE_SCRATCH=str(self.scratch),
                        FAKE_GCS_ROOT=str(self.root), FAKE_GCS_STATE=str(self.state), FAKE_GCS_LOG=str(self.log),
                        FAKE_IDF_LOG=str(self.idf_log), XDG_STATE_HOME=str(self.state_home),
                        IDF_DIR=str(self.tmp / 'no-idf'), **GIT_ENV)

    def git(self, *args, **env):
        return git(self.tmp, *args, **env)

    def commit(self):
        """Commits the tree as it is: a publish needs a clean one (#5524)."""
        self.git('add', '-A')
        self.git('commit', '-q', '--no-verify', '--allow-empty', '-m', 'tree')

    def dry_run(self, *args, **hooks):
        """The build dry run a publish needs first (#5524): VER unless ARGS say otherwise. Its calls are emptied from
        the logs, so a test sees only the publish's."""
        self.assertEqual(self.run_upload('--dry-run', *(args or (VER,)), **hooks), 0, self.out)
        self.log.write_text('')
        self.idf_log.write_text('')

    def recorded(self):
        """The record a build dry run of VER leaves (#5524), written by the tool's own helper: for the tests of the
        publish's later steps, which need one. The dry run itself, and the publish's check, are tested last."""
        subprocess.run([sys.executable, '-I', str(self.tmp / 'devices/firmware-release/dry_run_record.py'), 'write',
                        'circle', VER, hashlib.sha256(IMAGE).hexdigest()], env=self.env, check=True, capture_output=True)

    def seed(self, path, data):
        full = self.root / path
        full.parent.mkdir(parents=True, exist_ok=True)
        full.write_bytes(data if isinstance(data, bytes) else json.dumps(data).encode())
        st = json.loads(self.state.read_text())
        st['counter'] += 1
        st['gens'][path] = st['counter']
        self.state.write_text(json.dumps(st))

    def gen(self, path):
        return json.loads(self.state.read_text())['gens'].get(path)

    def run_upload(self, *args, default=('--no-build', VER), **hooks):
        ver_file = self.fw / 'version.txt'
        before = ver_file.read_bytes() if ver_file.exists() else None
        # Its own process group, so a FAKE_BUILD_SIGNAL reaches the script and never this test runner.
        r = subprocess.run(['bash', str(self.fw / 'scripts/upload-firmware.sh'), *(args or default)],
                           env={**self.env, **hooks}, capture_output=True, text=True, timeout=60,
                           start_new_session=True)
        self.out = r.stdout + r.stderr
        # Every run leaves version.txt byte for byte as it was before it (cleanup() puts back what it held, or removes
        # one the run created): published or not, the tree stays clean for the next publish (#5524).
        after = ver_file.read_bytes() if ver_file.exists() else None
        self.assertEqual(after, before, self.out)
        if r.returncode == 0:
            self.assertNotIn('>> restored version.txt', self.out)
        elif '>> restored version.txt' in self.out:
            self.assertIn('>> restored version.txt as it was before the run (release did not complete)', self.out)
        self.assertEqual(list(self.scratch.iterdir()), [], self.out)
        return r.returncode

    def calls(self):
        return [json.loads(line) for line in self.log.read_text().splitlines()]

    def writes_to(self, path):
        return [c for c in self.calls() if destination(c) == f'gs://fake/{path}']

    def manifest(self):
        return json.loads((self.root / META).read_text())

    def assert_commander(self, data):
        self.assertEqual(data['commander'], {
            'version': VER, 'url': f'{self.root.as_uri()}/{BIN_OBJ}',
            'sha256': hashlib.sha256(IMAGE).hexdigest(), 'size': len(IMAGE)})

    def test_empty_manifest_gets_commander(self):
        # An empty manifest, not a missing one: the published version must be readable (#5068).
        self.seed(META, {})
        self.recorded()
        self.assertEqual(self.run_upload(), 0, self.out)
        self.assertEqual(list(self.manifest()), ['commander'])
        self.assert_commander(self.manifest())
        self.assertEqual((self.root / BIN_OBJ).read_bytes(), IMAGE)
        headers = json.loads(self.state.read_text())['headers']
        self.assertEqual(headers[META], sorted(['--content-type=application/json', NOCACHE]))
        self.assertEqual(headers[BIN_OBJ], [NOCACHE])

    def test_other_boards_keys_survive(self):  # (b)
        pro = {'version': '0.1.25', 'url': 'u-pro', 'sha256': 'a' * 64, 'size': 7}
        mx = {'version': '0.0.3', 'url': 'u-max', 'sha256': 'b' * 64, 'size': 9}
        self.seed(META, {'harness-pro': pro, 'harness-max': mx, 'commander': {'version': '1.2.2'}})
        gen = self.gen(META)
        self.recorded()
        self.assertEqual(self.run_upload(), 0, self.out)
        data = self.manifest()
        self.assertEqual((data['harness-pro'], data['harness-max']), (pro, mx))
        self.assert_commander(data)
        # The merge starts from exactly the generation it then writes against, so no key can be lost to a race: the
        # check before the image upload and the write after it each read the manifest pinned there.
        reads = [c for c in self.calls() if c[:2] == ['storage', 'cp'] and c[2].startswith(f'gs://fake/{META}')]
        self.assertEqual([c[2] for c in reads], [f'gs://fake/{META}#{gen}'] * 2)
        self.assertIn(f'--if-generation-match={gen}', self.writes_to(META)[0])

    def test_notice_on_stderr_after_a_describe_is_not_the_generation(self):
        # gcloud can print a notice on stderr after a command that succeeded ("Updates are available ...").
        self.seed(META, {'harness-pro': {'version': '0.1.25'}})
        self.seed(BIN_OBJ, IMAGE)
        gen, bgen = self.gen(META), self.gen(BIN_OBJ)
        notice = '\nUpdates are available for some Google Cloud CLI components.\n'
        self.recorded()
        self.assertEqual(self.run_upload(FAKE_DESCRIBE_STDERR=notice), 0, self.out)
        self.assertIn(f'--if-generation-match={gen}', self.writes_to(META)[0])
        self.assertEqual((self.gen(BIN_OBJ), self.writes_to(BIN_OBJ)), (bgen, []))
        self.assert_commander(self.manifest())

    def assert_aborted_untouched(self, before, gen, message, **hooks):
        self.assertNotEqual(self.run_upload(**hooks), 0, self.out)
        self.assertIn(message, self.out)
        self.assertNotIn('Traceback', self.out)
        self.assertEqual((self.root / META).read_bytes(), before)
        self.assertEqual(self.gen(META), gen)
        self.assertEqual(self.writes_to(META) + self.writes_to(BIN_OBJ), [])

    def test_failed_manifest_describe_stops(self):  # (a)
        self.seed(META, {'harness-pro': {'version': '0.1.25'}})
        self.recorded()
        self.assert_aborted_untouched((self.root / META).read_bytes(), self.gen(META),
                                      f"cannot read gs://fake/{META}'s generation", FAKE_FAIL_DESCRIBE=META)
        self.assertIn(f'abort: cannot publish to gs://fake/{META} (the reason is above); nothing was uploaded', self.out)

    def test_describe_errors_that_only_mention_not_found_stop(self):  # (a)
        # Only gcloud's own 404 means "no manifest yet"; other errors that say "not found" or "404" stop the upload.
        self.seed(META, {'harness-pro': {'version': '0.1.25'}})
        self.recorded()
        for err in ('ERROR: (gcloud.storage.objects.describe) Unable to read file [/creds/wif.json]: file not found',
                    'ERROR: (gcloud.storage.objects.describe) HTTPError 503: backend error (request 404b7e)'):
            with self.subTest(err=err):
                self.log.write_text('')
                self.assert_aborted_untouched((self.root / META).read_bytes(), self.gen(META),
                                              f"cannot read gs://fake/{META}'s generation: {err}",
                                              FAKE_FAIL_DESCRIBE=META, FAKE_DESCRIBE_ERROR=err)

    def test_404_without_a_url_means_absent(self):
        # gcloud's other not-found form, used when the error carries no request URL (api_lib/storage/errors.py).
        err = f'ERROR: (gcloud.storage.objects.describe) HTTPError 404: No such object: fake/{META}'
        # The public copy reads (an empty manifest), while the bucket has none: written to the public root only,
        # with no generation, so the fake's describe answers 404 and the merge creates the object.
        (self.root / META).parent.mkdir(parents=True)
        (self.root / META).write_text('{}')
        self.recorded()
        self.assertEqual(self.run_upload(FAKE_FAIL_DESCRIBE=META, FAKE_DESCRIBE_ERROR=err), 0, self.out)
        self.assertEqual(list(self.manifest()), ['commander'])
        self.assertIn('--if-generation-match=0', self.writes_to(META)[0])

    def test_manifest_missing_from_the_bucket_is_created(self):
        # gcloud's usual not-found form for the manifest. The public copy reads (a cached copy of one since deleted):
        # written to the public root only, with no generation, so the merge creates the object.
        (self.root / META).parent.mkdir(parents=True)
        (self.root / META).write_text('{}')
        self.recorded()
        self.assertEqual(self.run_upload(), 0, self.out)
        self.assertIn(f'>> merged commander into gs://fake/{META} (over generation 0)', self.out)
        self.assertEqual(list(self.manifest()), ['commander'])
        self.assertIn('--if-generation-match=0', self.writes_to(META)[0])

    def test_describe_that_prints_no_generation_stops(self):  # (a)
        # An empty generation would reach the write as --if-generation-match=, which gcloud drops as unset
        # (request_config_factory.py), so the manifest would be overwritten with no precondition at all.
        self.seed(META, {'harness-pro': {'version': '0.1.25'}})
        self.recorded()
        self.assert_aborted_untouched((self.root / META).read_bytes(), self.gen(META),
                                      f"gs://fake/{META}'s generation '' is not a number",
                                      FAKE_DESCRIBE_STDOUT='')

    def test_failed_manifest_download_stops(self):  # (a)
        self.seed(META, {'harness-pro': {'version': '0.1.25'}})
        self.recorded()
        self.assert_aborted_untouched((self.root / META).read_bytes(), self.gen(META),
                                      f'cannot read gs://fake/{META}#', FAKE_FAIL_READ=META)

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

    # A readable manifest with no commander key (the first release of this key) starts from version.txt.
    def test_manifest_without_commander_publishes_from_version_txt(self):
        (self.fw / 'version.txt').write_text('1.2.2\n')
        self.commit()
        self.seed(META, {'harness-pro': {'version': '0.1.25'}})
        self.recorded()
        self.assertEqual(self.run_upload('--no-build'), 0, self.out)
        self.assertIn('no commander entry', self.out)
        self.assertIn('>> version: 1.2.2 -> 1.2.3', self.out)
        self.assert_commander(self.manifest())
        self.assertEqual(self.manifest()['harness-pro'], {'version': '0.1.25'})

    # The user's .curlrc is never read (#5109): one that says `include` put the response headers before the body,
    # so the manifest was not JSON and a good release stopped.
    def test_user_curlrc_is_not_read(self):
        home = self.tmp / 'home'
        home.mkdir()
        (home / '.curlrc').write_text('include\n')
        self.seed(META, {'harness-pro': {'version': '0.1.25'}, 'commander': {'version': '1.2.2'}})
        self.recorded()
        self.assertEqual(self.run_upload('--no-build', CURL_HOME=str(home), HOME=str(home),
                                         XDG_CONFIG_HOME=str(home)), 0, self.out)
        self.assertIn('>> current published version (from metadata.json): 1.2.2', self.out)
        self.assert_commander(self.manifest())

    # The read asks caches for a fresh copy, as devices/harness-pro's script does: a cached manifest names an
    # older version, and the merge's generation check covers only the write, never the version read here.
    # What curl prints on stderr after a good read is not the manifest either: read together with the body (a
    # .curlrc that said `verbose` did this before -q), it broke the JSON and stopped a good release.
    def test_published_version_is_read_past_caches(self):
        curl_log = self.tmp / 'curl.log'
        curl = self.tmp / 'bin' / 'curl'   # first on PATH: logs its arguments, prints on stderr, runs the real curl
        curl.write_text('#!' + sys.executable + ' -I\nimport json, os, sys\n'
                        f'open({str(curl_log)!r}, "a").write(json.dumps(sys.argv[1:]) + "\\n")\n'
                        'sys.stderr.write("* Connected to storage.googleapis.com\\n"); sys.stderr.flush()\n'
                        f'os.execv({shutil.which("curl")!r}, ["curl"] + sys.argv[1:])\n')
        curl.chmod(0o755)
        self.seed(META, {'commander': {'version': '1.2.2'}})
        self.recorded()
        self.assertEqual(self.run_upload('--no-build'), 0, self.out)
        self.assertIn('* Connected to storage.googleapis.com', self.out)
        self.assertIn('>> current published version (from metadata.json): 1.2.2', self.out)
        calls = [json.loads(line) for line in curl_log.read_text().splitlines()]
        self.assertEqual(len(calls), 1, calls)
        self.assertIn(['-H', 'Cache-Control: no-cache'], [calls[0][i:i + 2] for i in range(len(calls[0]))])
        # -q, which curl honours only as the first argument: no .curlrc is read (#5109).
        self.assertEqual(calls[0][0], '-q', calls)

    # The merge reads the bucket's own copy again (#5051), and one that is not a JSON object stops there even when
    # the public copy read well in step 1 (a cached copy, or a write in between). Here the public copy is served
    # from another folder, so only the bucket's is bad.
    def test_invalid_or_non_object_bucket_manifest_stops(self):  # (a)
        public = self.tmp / 'public'
        (public / META).parent.mkdir(parents=True)
        (public / META).write_text(json.dumps({'commander': {'version': '1.2.2'}}))
        self.recorded()
        for bad, message in ((b'{"harness-pro": ', 'is not a JSON object (JSONDecodeError: Expecting value'),
                             (b'["harness-pro"]', 'is not a JSON object')):
            with self.subTest(manifest=bad):
                self.seed(META, bad)
                self.log.write_text('')
                self.assert_aborted_untouched(bad, self.gen(META), message, GCS_PUBLIC_BASE_URL=public.as_uri())
                self.assertIn('>> current published version (from metadata.json): 1.2.2', self.out)

    # The version step 1 read must still be the bucket's when the merge reads it (#5068), as devices/harness-pro's
    # script checks: someone who published meanwhile (an explicit higher version mid-build) would otherwise be
    # rolled back by our generation-matched write. The public copy is served from another folder, as above.
    def assert_bucket_commander_differs_stops(self, public_manifest, bucket_manifest, message):
        self.setUp()
        public = self.tmp / 'public'
        (public / META).parent.mkdir(parents=True)
        (public / META).write_text(json.dumps(public_manifest))
        if bucket_manifest is not None:
            self.seed(META, bucket_manifest)
        before = (self.root / META).read_bytes() if bucket_manifest is not None else None
        gen = self.gen(META)
        self.recorded()
        self.assertNotEqual(self.run_upload(GCS_PUBLIC_BASE_URL=public.as_uri()), 0, self.out)
        self.assertIn(message, self.out)
        self.assertIn('someone published meanwhile', self.out)
        self.assertNotIn('Traceback', self.out)
        # Nothing went to the bucket: no image, no manifest, and the manifest's bytes and generation are as seeded.
        self.assertEqual([c for c in self.calls() if (destination(c) or '').startswith('gs://')], [])
        self.assertFalse((self.root / BIN_OBJ).exists())
        if bucket_manifest is None:
            self.assertFalse((self.root / META).exists())
        else:
            self.assertEqual((self.root / META).read_bytes(), before)
        self.assertEqual(self.gen(META), gen)

    def test_bucket_commander_published_meanwhile_stops(self):
        self.assert_bucket_commander_differs_stops(
            {'harness-pro': {'version': '0.1.25'}, 'commander': {'version': '1.2.2'}},
            {'harness-pro': {'version': '0.1.25'}, 'commander': {'version': '2.0.0'}},
            "commander holds 2.0.0, not 1.2.2")

    def test_bucket_commander_absent_on_one_side_stops(self):
        pro = {'harness-pro': {'version': '0.1.25'}}
        for public, bucket, message in (
                ({**pro, 'commander': {'version': '1.2.2'}}, pro, "commander holds none, not 1.2.2"),
                ({**pro, 'commander': {'version': '1.2.2'}}, None, "commander holds none, not 1.2.2"),
                (pro, {**pro, 'commander': {'version': '1.2.2'}}, "commander holds 1.2.2, not none")):
            with self.subTest(public=public, bucket=bucket):
                self.assert_bucket_commander_differs_stops(public, bucket, message)

    # Another board publishing between the manifest's read and its write is read again and kept, and the release goes on
    # (#5421; before, it stopped to be run again with --no-build).
    def test_another_boards_write_between_read_and_write_is_kept(self):  # (c)
        self.seed(META, {'harness-pro': {'version': '0.1.25'}})
        self.recorded()
        self.assertEqual(self.run_upload(FAKE_BUMP_AFTER_READ=META, FAKE_BUMP_AT='2'), 0, self.out)
        self.assertIn(f'gs://fake/{META} changed since it was read', self.out)
        self.assertEqual(self.manifest()['racer'], {'version': '9.9.9'})
        self.assertEqual(self.manifest()['harness-pro'], {'version': '0.1.25'})
        self.assert_commander(self.manifest())

    # Someone publishing the commander key itself meanwhile stops it: this release counted its version from what the
    # key held. The image stays for a --no-build re-run, and their entry stays.
    def test_commander_published_between_read_and_write_stops(self):  # (c)
        self.seed(META, {'harness-pro': {'version': '0.1.25'}})
        self.recorded()
        self.assertNotEqual(self.run_upload(FAKE_BUMP_AFTER_READ=META, FAKE_BUMP_AT='2', FAKE_BUMP_KEY='commander'), 0,
                            self.out)
        self.assertIn('commander holds 9.9.9, not none: someone published meanwhile', self.out)
        self.assertIn('If commander was published meanwhile, a re-run stops again', self.out)
        self.assertEqual(self.manifest()['commander'], {'version': '9.9.9'})

    def test_identical_existing_image_is_accepted(self):  # (d)
        self.seed(META, {'harness-pro': {'version': '0.1.25'}})
        self.seed(BIN_OBJ, IMAGE)
        gen = self.gen(BIN_OBJ)
        self.recorded()
        self.assertEqual(self.run_upload(), 0, self.out)
        self.assertIn(f'already uploaded: gs://fake/{BIN_OBJ}', self.out)
        self.assertEqual(self.writes_to(BIN_OBJ), [])
        self.assertEqual(self.gen(BIN_OBJ), gen)
        self.assert_commander(self.manifest())

    # The auto-bumped --no-build re-run after a lost manifest race (#5051): it publishes the image already in bin/ under
    # the manifest's patch + 1, not the version above it a build would take (#5361).
    def test_no_build_rerun_after_a_lost_race_publishes_the_uploaded_image(self):
        self.seed(META, {'harness-pro': {'version': '0.1.25'}, 'commander': {'version': '1.2.2'}})
        self.seed(BIN_OBJ, IMAGE)
        self.recorded()
        self.assertEqual(self.run_upload('--no-build'), 0, self.out)
        self.assertIn(f'already uploaded: gs://fake/{BIN_OBJ}', self.out)
        self.assertEqual(self.manifest()['commander']['version'], VER)

    # The versions repoints withdrew outlive the release (#5361): no later repoint goes back to one.
    def test_a_release_keeps_the_withdrawn_versions(self):
        self.seed(META, {'harness-pro': {'version': '0.1.25'}, 'commander': {'version': '1.2.2', 'withdrawn': ['1.2.1']}})
        self.recorded()
        self.assertEqual(self.run_upload(), 0, self.out)
        self.assertEqual(self.manifest()['commander']['withdrawn'], ['1.2.1'])
        self.assertEqual(self.manifest()['commander']['version'], VER)

    def test_image_uploaded_by_someone_else_after_the_check_stops(self):
        # --no-clobber would skip silently here, and the manifest would then name their bytes with our sha256.
        self.seed(META, {'harness-pro': {'version': '0.1.25'}})
        before, mgen = (self.root / META).read_bytes(), self.gen(META)
        self.recorded()
        self.assertNotEqual(self.run_upload(FAKE_RACE_AFTER_DESCRIBE=BIN_OBJ), 0, self.out)
        self.assertIn(f'abort: cannot upload gs://fake/{BIN_OBJ}', self.out)
        self.assertEqual((self.root / BIN_OBJ).read_bytes(), b'racer image')
        self.assertEqual(((self.root / META).read_bytes(), self.gen(META)), (before, mgen))
        self.assertEqual(self.writes_to(META), [])

    # #5413: an image someone uploads after our check with our very bytes is read back and accepted (scripts/
    # gcs_put_once.py), and the release goes on; before, a lost race stopped it to be run again with --no-build.
    def test_image_uploaded_by_someone_else_with_the_same_bytes_is_accepted(self):
        self.seed(META, {'harness-pro': {'version': '0.1.25'}})
        same = self.tmp / 'same.bin'
        same.write_bytes(IMAGE)
        self.recorded()
        self.assertEqual(self.run_upload(FAKE_RACE_AFTER_DESCRIBE=BIN_OBJ, FAKE_RACE_CONTENT=str(same)), 0, self.out)
        self.assertIn(f'already uploaded: gs://fake/{BIN_OBJ}', self.out)
        self.assertEqual((self.root / BIN_OBJ).read_bytes(), IMAGE)
        self.assert_commander(self.manifest())

    def test_different_existing_image_stops(self):  # (e)
        other = b'another image under the same version'
        self.seed(BIN_OBJ, other)
        self.seed(META, {'commander': {'version': '1.2.2'}})
        gen, mgen = self.gen(BIN_OBJ), self.gen(META)
        self.recorded()
        self.assertNotEqual(self.run_upload(), 0, self.out)
        # The one check (#5413) names the object, both sizes and our sha256; a size that differs needs no read.
        for part in (f'error: gs://fake/{BIN_OBJ} already holds different bytes', f'abort: cannot upload gs://fake/{BIN_OBJ}',
                     f'{len(other)} bytes', f'{len(IMAGE)} bytes', hashlib.sha256(IMAGE).hexdigest()):
            self.assertIn(part, self.out)
        self.assertEqual((self.root / BIN_OBJ).read_bytes(), other)
        self.assertEqual((self.gen(BIN_OBJ), self.gen(META)), (gen, mgen))
        self.assertEqual(self.writes_to(BIN_OBJ) + self.writes_to(META), [])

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
        self.assertEqual(json.loads(self.idf_log.read_text().splitlines()[-1])[3], str(fresh))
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


if __name__ == '__main__':
    unittest.main()

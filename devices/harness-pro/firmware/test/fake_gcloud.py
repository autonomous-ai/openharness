"""A fake `gcloud storage` for test_upload_checks.sh, faithful to Cloud SDK 516.0.0 (#5051).

Objects live under FAKE_GCS_ROOT (curl reads them back over file://), generations and upload headers in the JSON
FAKE_GCS_STATE, and every call is appended to FAKE_GCS_LOG as a JSON list. The bucket is GCS_BUCKET. Hooks, each set by
one case: FAKE_FAIL_DESCRIBE (an object whose describe fails with FAKE_DESCRIBE_ERROR, else a 403),
FAKE_DESCRIBE_STDOUT_FOR + FAKE_DESCRIBE_STDOUT (what that object's describe prints instead of its generation),
FAKE_DESCRIBE_STDERR (a notice after every describe that succeeds), FAKE_RACE_AFTER_DESCRIBE (someone uploads that
object right after we saw it missing; FAKE_RACE_CONTENT names a file whose bytes they upload) and FAKE_BUMP_AFTER_READ
(another board publishes right after our read, once: on read FAKE_BUMP_AT, the first by default, setting key
FAKE_BUMP_KEY, "racer" by default, to version 9.9.9). For scripts/gcs_put_once.py (#5413): describe --format=json and cat. For the
repoint (#5361): FAKE_DESCRIBE_SIZE_FOR + FAKE_DESCRIBE_SIZE (the size that object's describe reports instead of its
own), FAKE_CORRUPT_WRITE (an object written as {} whatever was sent) and `storage ls`.
"""
import json
import os
import sys
import urllib.parse

root, state_path, log = os.environ['FAKE_GCS_ROOT'], os.environ['FAKE_GCS_STATE'], os.environ['FAKE_GCS_LOG']
prefix = 'gs://%s/' % os.environ['GCS_BUCKET']
args = sys.argv[1:]
with open(log, 'a') as f:
    f.write(json.dumps(args) + '\n')
with open(state_path) as f:
    state = json.load(f)


def save():
    with open(state_path, 'w') as f:
        json.dump(state, f)


def put(path, data):
    full = os.path.join(root, path)
    os.makedirs(os.path.dirname(full), exist_ok=True)
    with open(full, 'wb') as f:
        f.write(data)
    state['counter'] += 1
    state['gens'][path] = state['counter']


def obj(url):
    assert url.startswith(prefix), url
    path, _, gen = url[len(prefix):].partition('#')
    return path, gen


def die(msg):
    sys.stderr.write(msg + '\n')
    sys.exit(1)


if args in (['--help'], ['storage', '--help']):
    sys.exit(0)
describe = args[:3] == ['storage', 'objects', 'describe']
rest = args[3:] if describe else args[2:]
flags = [a for a in rest if a.startswith('--')]
pos = [a for a in rest if not a.startswith('--')]
if describe:
    assert flags in (['--format=value(generation)'], ['--format=value(generation,size)'], ['--format=json']), flags
    path, _ = obj(pos[0])
    if path == os.environ.get('FAKE_FAIL_DESCRIBE'):
        die(os.environ.get('FAKE_DESCRIBE_ERROR') or
            'ERROR: (gcloud.storage.objects.describe) HTTPError 403: caller does not have storage.objects.get access')
    gen = state['gens'].get(path)
    if gen is None and path == os.environ.get('FAKE_RACE_AFTER_DESCRIBE'):
        racer = os.environ.get('FAKE_RACE_CONTENT')
        put(path, open(racer, 'rb').read() if racer else b'racer image')
        save()
    if gen is None:
        # gcloud names the object as its request URL does, '/' as %2F (googlecloudsdk api_lib/storage/errors.py).
        die('ERROR: (gcloud.storage.objects.describe) %s%s not found: 404.' % (prefix, urllib.parse.quote(path, safe='')))
    if flags == ['--format=json']:
        print(json.dumps({'generation': str(gen), 'size': os.path.getsize(os.path.join(root, path))}))
        sys.exit(0)
    if flags == ['--format=value(generation,size)']:
        size = os.path.getsize(os.path.join(root, path))
        if path == os.environ.get('FAKE_DESCRIBE_SIZE_FOR'):
            size = os.environ['FAKE_DESCRIBE_SIZE']
        gen = '%s\t%s' % (gen, size)
    print(os.environ['FAKE_DESCRIBE_STDOUT'] if path == os.environ.get('FAKE_DESCRIBE_STDOUT_FOR') else gen)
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
    path, _ = obj(pos[0])
    found = sorted(p for p in state['gens'] if p.startswith(path))
    if not found:
        die('ERROR: (gcloud.storage.ls) One or more URLs matched no objects.')
    print('\n'.join(prefix + p for p in found))
    sys.exit(0)
if args[:2] == ['storage', 'cp'] and len(pos) == 2:
    src, dst = pos
    if src.startswith('gs://'):
        path, gen = obj(src)
        cur = state['gens'].get(path)
        if gen and not gen.isdigit():
            die('ERROR: (gcloud.storage.cp) Invalid generation: %r' % gen)
        if cur is None or (gen and int(gen) != cur):
            die('ERROR: (gcloud.storage.cp) The following URLs matched no objects or files: %s' % src)
        with open(os.path.join(root, path), 'rb') as f:
            data = f.read()
        with open(dst, 'wb') as f:
            f.write(data)
        if path == os.environ.get('FAKE_BUMP_AFTER_READ'):
            state['reads'] = state.get('reads', 0) + 1
            if state['reads'] == int(os.environ.get('FAKE_BUMP_AT', '1')):
                other = json.loads(data)
                other[os.environ.get('FAKE_BUMP_KEY', 'racer')] = {'version': '9.9.9'}
                put(path, json.dumps(other).encode())
            save()
        sys.exit(0)
    path, _ = obj(dst)
    cur = state['gens'].get(path)
    # An empty --if-generation-match= is dropped as unset (command_lib/storage/request_config_factory.py).
    pre = [fl.split('=', 1)[1] for fl in flags if fl.startswith('--if-generation-match=')]
    pre = [p for p in pre if p]
    if '--no-clobber' in flags and pre:
        die('ERROR: (gcloud.storage.cp) Cannot specify both generation precondition and no-clobber.')
    if '--no-clobber' in flags and cur is not None:
        sys.stderr.write('Skipping existing destination item (no-clobber): %s\n' % dst)
        sys.exit(0)
    if pre and int(pre[0]) != (cur or 0):
        die('ERROR: (gcloud.storage.cp) HTTPError 412: At least one of the pre-conditions you specified did not hold.')
    with open(src, 'rb') as f:
        put(path, b'{}' if path == os.environ.get('FAKE_CORRUPT_WRITE') else f.read())
    state['headers'][path] = sorted(fl for fl in flags if fl.startswith(('--content-type', '--cache-control')))
    save()
    sys.exit(0)
die('fake gcloud: unsupported call %r' % (args,))

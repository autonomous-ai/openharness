"""Point a board's firmware manifest entry back at an image that board already published, for a bad release (#5361).

The one helper both release tools hand their --repoint to: the round dial's scripts/upload-firmware.sh and the Pro's,
which serves the Pro and the Max. It also gives both tools the highest version in a board's bin/, so the next upload
after a repoint skips the bad version, which stays published and is never overwritten.

    repoint.py repoint BOARD X.Y.Z [--dry-run] [--sha256 HEX]
    repoint.py next-base BOARD [--no-list] [X.Y.Z ...]
        prints the highest of the versions given and, without --no-list, of the images in BOARD's bin/

A repoint stops more devices from taking the bad version; one already on it does not go back. It adds the version it
stepped back from to the entry's `withdrawn` list (the daemon and the flashers read only version, url, sha256 and
size), which both tools' release merges carry forward: no release takes a withdrawn version, built or --no-build, and
no repoint goes back to one. Only `gcloud storage` touches the
bucket (GCS_BUCKET, GCS_PUBLIC_BASE_URL as the tools read them). A refusal writes nothing; once the write has landed,
a failure says so.
"""
import atexit
import hashlib
import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile

# Python reads compiled files only from a new, empty folder, so what runs is the reviewed source (#5260).
sys.pycache_prefix = tempfile.mkdtemp()
sys.dont_write_bytecode = True
atexit.register(shutil.rmtree, sys.pycache_prefix, True)

# The one manifest reader and writer of every release (#5434), at the repository's root: the manifest is read pinned at
# a generation and written over that generation alone (--at), so a repoint never lands on a manifest that moved.
_spec = importlib.util.spec_from_file_location(
    'gcs_manifest', os.path.join(os.path.dirname(os.path.realpath(__file__)), '..', '..', 'scripts', 'gcs_manifest.py'))
manifests = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(manifests)

# BOARD: (manifest key, its images in the bucket, its app's project name). An image is only ever taken from the
# board's own folder, named by the version alone: never a path from input, never another board's.
BOARDS = {
    'circle': ('commander', 'harness/esp32/bin', 'interns_commander'),
    'pro': ('harness-pro', 'harness/esp32-pro/bin', 'harness_pro'),
    'max': ('harness-max', 'harness/esp32-max/bin', 'harness_max'),
}
METADATA = 'harness/esp32/ota/metadata.json'
NOCACHE = '--cache-control=no-cache, no-store, must-revalidate'
# Up to six digits a part: a listed or given version past that (a stray 999999999.0.0.bin) is not a version here.
PLAIN = re.compile(r'([0-9]{1,6})\.([0-9]{1,6})\.([0-9]{1,6})')


def refuse(why):
    sys.exit('refused: ' + why)


def order(version):
    return tuple(int(part) for part in PLAIN.fullmatch(version).groups())


def bucket():
    name = os.environ.get('GCS_BUCKET') or 's3-autonomous-upgrade-3'
    return name, (os.environ.get('GCS_PUBLIC_BASE_URL') or f'https://storage.googleapis.com/{name}').rstrip('/')


def gcloud(*args):
    try:
        return subprocess.run(['gcloud', 'storage', *args], capture_output=True, text=True)
    except FileNotFoundError:
        refuse('gcloud not found: install and authenticate the gcloud SDK')


def describe(url, stop=refuse):
    """(generation, size), or (0, 0) when gcloud says the object is not found (its 404 alone); else it stops."""
    r = gcloud('objects', 'describe', url, '--format=value(generation,size)')
    if r.returncode != 0:
        if re.search(r'not found: 404\.|HTTPError 404:', r.stderr):
            return 0, 0
        stop(f'cannot describe {url}: {r.stderr.strip()}')
    fields = r.stdout.split()
    if len(fields) != 2 or not all(f.isdigit() for f in fields):
        stop(f'cannot describe {url}: {r.stdout.strip()!r} is not a generation and a size')
    return int(fields[0]), int(fields[1])


def read(url, generation, stop=refuse):
    """The object's bytes at that generation, never a later one."""
    with tempfile.TemporaryDirectory() as scratch:
        path = os.path.join(scratch, 'object')
        r = gcloud('cp', f'{url}#{generation}', path)
        if r.returncode != 0:
            stop(f'cannot read {url}#{generation}: {r.stderr.strip()}')
        with open(path, 'rb') as f:
            return f.read()


def published(board):
    """The X.Y.Z of every image in the board's bin/."""
    name, _ = bucket()
    folder = f'gs://{name}/{BOARDS[board][1]}/'
    r = gcloud('ls', folder)
    if r.returncode != 0:
        if 'matched no objects' in r.stderr:
            return []
        refuse(f'cannot list {folder}: {r.stderr.strip()}')
    found = (re.fullmatch(re.escape(folder) + r'(.+)\.bin', line.strip()) for line in r.stdout.splitlines())
    return [m[1] for m in found if m and PLAIN.fullmatch(m[1])]


def next_base(board, versions, listed):
    """The version the next release bumps: the highest of those given (the manifest's, the one a repoint withdrew) and,
    for a build, of the images in the board's bin/."""
    versions = [v for v in versions if v]
    for v in versions:
        if not PLAIN.fullmatch(v):
            refuse(f'{v!r} is not X.Y.Z')
    versions += published(board) if listed else []
    print(max(versions, key=order) if versions else '')


def read_manifest(url, stop=refuse):
    """(generation, the manifest pinned there); (0, None) when gcloud says it is not there. Through gcs_manifest.py: a
    manifest that is not a JSON object, or holds NaN or Infinity, which no device reads back as written, stops."""
    try:
        generation = manifests.generation(manifests.gcloud, url)
        return generation, (manifests.read(manifests.gcloud, url, generation) if generation else None)
    except manifests.Moved:
        stop(f'{url} changed while it was read')
    except manifests.Stop as e:
        stop(f'the manifest: {e}')
    except (OSError, subprocess.SubprocessError) as e:   # gcloud missing, or past its timeout
        stop(f'gcloud failed reading {url}: {e}')


def write_manifest(meta_url, key, entry, generation):
    """This key, whole, over the generation checked alone; every other key as read there."""
    try:
        manifests.write(meta_url, [('key', key, entry)], {'at': generation}, log=lambda line: None)
    except manifests.Stop as e:
        refuse(f'the manifest changed since it was read (generation {generation}), or the write failed: {e}. '
               'Most likely nothing was written; run it again: a repeat run says what holds.')
    except (OSError, subprocess.SubprocessError) as e:
        refuse(f'the manifest write may have landed or not (gcloud: {e}): check {meta_url} before anything else; '
               'a repeat run says what holds.')


def manifest_entry(manifest, key):
    if not isinstance(manifest, dict):
        refuse('the manifest is not a JSON object')
    entry = manifest.get(key)
    if not isinstance(entry, dict) or not isinstance(entry.get('version'), str) or not PLAIN.fullmatch(entry['version']):
        refuse(f'the manifest has no {key} entry with an X.Y.Z version to repoint')
    return entry


def app_version_and_project(image):
    """esp_app_desc_t: magic 0xABCD5432 at 0x20, version at 0x30, project_name at 0x50."""
    desc = image[0x20:0x70]
    if len(desc) < 0x50 or desc[:4] != bytes.fromhex('3254cdab'):
        return None, None
    text = lambda raw: raw.split(b'\0')[0].decode('ascii', 'replace')
    return text(desc[0x10:0x30]), text(desc[0x30:0x50])


def describe_entry(entry):
    return f"{entry['version']} (sha256 {entry.get('sha256')}, {entry.get('size')} bytes)"


def repoint(board, version, dry_run, sha256):
    key, folder, project = BOARDS[board]
    if not PLAIN.fullmatch(version):
        refuse(f'{version!r} is not X.Y.Z')
    name, base = bucket()
    meta_url = f'gs://{name}/{METADATA}'
    meta_gen, manifest = read_manifest(meta_url)
    if not meta_gen:
        refuse(f'{meta_url} does not exist')
    entry = manifest_entry(manifest, key)
    withdrawn = entry.get('withdrawn', [])
    if not isinstance(withdrawn, list) or len(withdrawn) > 64 or not all(
            isinstance(v, str) and PLAIN.fullmatch(v) for v in withdrawn):
        refuse(f'the manifest {key} withdrawn {withdrawn!r} is not a list of X.Y.Z')
    # The published url is exactly this base, the board's folder and its version: a GCS_PUBLIC_BASE_URL left over from
    # another bucket or host, or only a prefix of the right one, would point devices elsewhere.
    if entry.get('url') != f"{base}/{folder}/{entry['version']}.bin":
        refuse(f"GCS_PUBLIC_BASE_URL {base} does not build the published {key} url {entry.get('url')!r}")
    if version in withdrawn:
        refuse(f'{version} was withdrawn by a repoint: pick an earlier image that was good')

    path = f'{folder}/{version}.bin'
    image_url = f'gs://{name}/{path}'
    image_gen, size = describe(image_url)
    if not image_gen:
        refuse(f'{path} does not exist: a repoint only goes back to an image this board published')
    image = read(image_url, image_gen)
    if len(image) != size:
        refuse(f'size mismatch: {image_url}#{image_gen} is {size} bytes in the bucket, {len(image)} read back')
    digest = hashlib.sha256(image).hexdigest()
    if sha256 and sha256.lower() != digest:
        refuse(f'sha256 mismatch: {path} is {digest}, not the {sha256} given')
    own_version, own_project = app_version_and_project(image)
    if own_version is None:
        refuse(f'{path} has no app description')
    if own_project != project:
        refuse(f"{path}: project is '{own_project}', want {project}")
    if own_version != version:
        refuse(f"{path}: version is '{own_version}', want {version}")

    target = {'version': version, 'url': f'{base}/{path}', 'sha256': digest, 'size': len(image)}
    if {k: entry.get(k) for k in target} == target:
        print(f'{key} already at {version}; nothing changed')
        return
    if order(version) >= order(entry['version']):
        refuse(f"{version} is not below the published {entry['version']}: a repoint only goes back to an earlier image")
    now_withdrawn = sorted(set(withdrawn + [entry['version']]), key=order)[-64:]
    change = f'{key}: {describe_entry(entry)} -> {describe_entry(target)}, withdrawn {", ".join(now_withdrawn)}'
    if dry_run:
        print('>> DRY RUN: nothing written. Would set ' + change)
        print(f'gcloud storage cp --if-generation-match={meta_gen} --content-type=application/json '
              f"'{NOCACHE}' DST.json {meta_url}")
        return

    entry_now = {**target, 'withdrawn': now_withdrawn}
    # The image must still be the one checked: a generation that moved means someone wrote it since.
    if describe(image_url)[0] != image_gen:
        refuse(f'{image_url} changed since it was read; nothing written')
    write_manifest(meta_url, key, entry_now, meta_gen)
    # Read back: this key as written, and the image it names still the one checked. Another board's key may have moved
    # since: that is its release, not ours. Every stop from here on says the write landed.
    def written(why):
        sys.exit(f'abort: the manifest WAS written ({change}), but {why}. Check {meta_url} before anything else.')

    _, back = read_manifest(meta_url, written)
    if not isinstance(back, dict) or back.get(key) != entry_now:
        written(f'the manifest read back is not what was written: {key} is now '
                f'{json.dumps(back.get(key) if isinstance(back, dict) else back)}')
    if describe(image_url, written)[0] != image_gen:
        written(f'{image_url} changed since it was checked: the entry names bytes the bucket may no longer hold')
    print('>> repointed ' + change)


def main(argv):
    usage = 'usage: repoint.py repoint BOARD X.Y.Z [--dry-run] [--sha256 HEX] | next-base BOARD [--no-list] [X.Y.Z ...]'
    if len(argv) < 2 or argv[1] not in BOARDS:
        sys.exit(usage)
    command, board, rest = argv[0], argv[1], argv[2:]
    if command == 'next-base':
        listed = '--no-list' not in rest
        next_base(board, [v for v in rest if v != '--no-list'], listed)
    elif command == 'repoint' and rest:
        version, flags, dry_run, sha256 = rest[0], rest[1:], False, ''
        while flags:
            if flags[0] == '--dry-run':
                dry_run, flags = True, flags[1:]
            elif flags[0] == '--sha256' and len(flags) > 1 and re.fullmatch(r'[0-9a-fA-F]{64}', flags[1]):
                sha256, flags = flags[1], flags[2:]
            else:
                sys.exit(usage)
        repoint(board, version, dry_run, sha256)
    else:
        sys.exit(usage)


if __name__ == '__main__':
    main(sys.argv[1:])

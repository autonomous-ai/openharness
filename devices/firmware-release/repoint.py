"""Point a board's firmware manifest entry back at an image that board already published, for a bad release (#5361).

The one helper both release tools hand their --repoint to: the round dial's scripts/upload-firmware.sh and the Pro's,
which serves the Pro and the Max. It also gives both tools the highest version in a board's bin/, so the next upload
after a repoint skips the bad version, which stays published and is never overwritten.

    repoint.py repoint BOARD X.Y.Z [--dry-run] [--sha256 HEX]
    repoint.py next-base BOARD [X.Y.Z]   prints the higher of X.Y.Z and the highest image in BOARD's bin/

A repoint stops more devices from taking the bad version; one already on it does not go back. Only `gcloud storage`
touches the bucket (GCS_BUCKET, GCS_PUBLIC_BASE_URL as the tools read them); every refusal writes nothing.
"""
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile

# BOARD: (manifest key, its images in the bucket, its app's project name). An image is only ever taken from the
# board's own folder, named by the version alone: never a path from input, never another board's.
BOARDS = {
    'circle': ('commander', 'harness/esp32/bin', 'interns_commander'),
    'pro': ('harness-pro', 'harness/esp32-pro/bin', 'harness_pro'),
    'max': ('harness-max', 'harness/esp32-max/bin', 'harness_max'),
}
METADATA = 'harness/esp32/ota/metadata.json'
NOCACHE = '--cache-control=no-cache, no-store, must-revalidate'
PLAIN = re.compile(r'([0-9]+)\.([0-9]+)\.([0-9]+)')


def refuse(why):
    sys.exit('refused: ' + why)


def order(version):
    return tuple(int(part) for part in PLAIN.fullmatch(version).groups())


def bucket():
    name = os.environ.get('GCS_BUCKET') or 's3-autonomous-upgrade-3'
    return name, (os.environ.get('GCS_PUBLIC_BASE_URL') or f'https://storage.googleapis.com/{name}').rstrip('/')


def gcloud(*args):
    return subprocess.run(['gcloud', 'storage', *args], capture_output=True, text=True)


def describe(url):
    """(generation, size), or (0, 0) when gcloud says the object is not found (its 404 alone); else it stops."""
    r = gcloud('objects', 'describe', url, '--format=value(generation,size)')
    if r.returncode != 0:
        if re.search(r'not found: 404\.|HTTPError 404:', r.stderr):
            return 0, 0
        refuse(f'cannot describe {url}: {r.stderr.strip()}')
    fields = r.stdout.split()
    if len(fields) != 2 or not all(f.isdigit() for f in fields):
        refuse(f'cannot describe {url}: {r.stdout.strip()!r} is not a generation and a size')
    return int(fields[0]), int(fields[1])


def read(url, generation):
    """The object's bytes at that generation, never a later one."""
    with tempfile.TemporaryDirectory() as scratch:
        path = os.path.join(scratch, 'object')
        r = gcloud('cp', f'{url}#{generation}', path)
        if r.returncode != 0:
            refuse(f'cannot read {url}#{generation}: {r.stderr.strip()}')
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
    found = (re.fullmatch(re.escape(folder) + r'([0-9]+\.[0-9]+\.[0-9]+)\.bin', line.strip()) for line in r.stdout.splitlines())
    return [m[1] for m in found if m]


def next_base(board, current):
    """The version the next release bumps: the higher of the manifest's and the highest image in the board's bin/."""
    if current and not PLAIN.fullmatch(current):
        refuse(f'{current!r} is not X.Y.Z')
    versions = published(board) + ([current] if current else [])
    print(max(versions, key=order) if versions else '')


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
    meta_gen, _ = describe(meta_url)
    if not meta_gen:
        refuse(f'{meta_url} does not exist')
    try:
        manifest = json.loads(read(meta_url, meta_gen))
    except ValueError as e:
        refuse(f'the manifest is not valid JSON: {e}')
    entry = manifest_entry(manifest, key)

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
    if entry == target:
        print(f'{key} already at {version}; nothing changed')
        return
    if order(version) >= order(entry['version']):
        refuse(f"{version} is not below the published {entry['version']}: a repoint only goes back to an earlier image")
    change = f'{key}: {describe_entry(entry)} -> {describe_entry(target)}'
    if dry_run:
        print('>> DRY RUN: nothing written. Would set ' + change)
        print(f'gcloud storage cp --if-generation-match={meta_gen} --content-type=application/json '
              f"'{NOCACHE}' DST.json {meta_url}")
        return

    updated = dict(manifest)
    updated[key] = target
    # The image must still be the one checked: a generation that moved means someone wrote it since.
    if describe(image_url)[0] != image_gen:
        refuse(f'{image_url} changed since it was read; nothing written')
    with tempfile.TemporaryDirectory() as scratch:
        dst = os.path.join(scratch, 'metadata.json')
        with open(dst, 'w') as f:
            json.dump(updated, f, indent=2)
            f.write('\n')
        r = gcloud('cp', f'--if-generation-match={meta_gen}', '--content-type=application/json', NOCACHE, dst, meta_url)
        if r.returncode != 0:
            refuse(f'the manifest changed since it was read (generation {meta_gen}), or the write failed: '
                   f'{r.stderr.strip()}. Nothing was written; run it again.')
    # Read back: the manifest as written, and the image it names still the one checked.
    back_gen, _ = describe(meta_url)
    back = json.loads(read(meta_url, back_gen)) if back_gen else None
    if back != updated or describe(image_url)[0] != image_gen:
        sys.exit(f'abort: the manifest read back is not what was written (generation {back_gen}): '
                 f'{key} is now {json.dumps((back or {}).get(key))}. Check {meta_url} before anything else.')
    print('>> repointed ' + change)


def main(argv):
    usage = 'usage: repoint.py repoint BOARD X.Y.Z [--dry-run] [--sha256 HEX] | next-base BOARD [X.Y.Z]'
    if len(argv) < 2 or argv[1] not in BOARDS:
        sys.exit(usage)
    command, board, rest = argv[0], argv[1], argv[2:]
    if command == 'next-base' and len(rest) <= 1:
        next_base(board, rest[0] if rest else '')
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

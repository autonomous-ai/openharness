import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

// The real script against a fake nodejs.org (file://) and a fake gpgv. What is checked is what the script does
// with their answers. gpgv's own verification is gpg's, run for real by the workflow (Step 5).
const script = join(process.cwd(), 'scripts', 'publish-node-runtime-windows.sh')
const sha = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex')
const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

function fixture(options: { signed?: boolean; tamper?: boolean; keyringSha?: string; dryRun?: string; dropArm64Line?: boolean; gcloud?: string; metadataPath?: string } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'harness-node-win-'))
  dirs.push(root)
  const dist = join(root, 'dist', 'v22.0.0')
  mkdirSync(dist, { recursive: true })
  const lines = ['x64', 'arm64'].map((arch) => {
    const name = `node-v22.0.0-win-${arch}.zip`
    writeFileSync(join(dist, name), `zip ${arch}`)
    return `${sha(options.tamper && arch === 'arm64' ? 'other bytes' : `zip ${arch}`)}  ${name}`
  })
  writeFileSync(join(dist, 'SHASUMS256.txt'), (options.dropArm64Line ? lines.slice(0, 1) : lines).join('\n') + '\n')
  writeFileSync(join(dist, 'SHASUMS256.txt.sig'), 'signature')
  writeFileSync(join(root, 'pubring.kbx'), 'keyring')
  const bin = join(root, 'bin')
  mkdirSync(bin)
  writeFileSync(join(bin, 'gpgv'), `#!/bin/sh\necho "$@" > "${join(root, 'gpgv-args')}"\nexit ${options.signed === false ? 1 : 0}\n`)
  chmodSync(join(bin, 'gpgv'), 0o755)
  if (options.gcloud) {
    writeFileSync(join(bin, 'gcloud'), `#!/bin/sh\necho "$@" >> '${join(root, 'gcloud.log')}'\n${options.gcloud}`)
    chmodSync(join(bin, 'gcloud'), 0o755)
  }
  const result = spawnSync('bash', [script, '22.0.0'], {
    encoding: 'utf8',
    env: {
      ...process.env, PATH: `${bin}:${process.env.PATH}`, DRY_RUN: options.dryRun ?? '1', DRY_RUN_OUT: join(root, 'out'),
      NODE_DIST_BASE: `file://${join(root, 'dist')}`, NODE_RELEASE_KEYRING_URL: `file://${join(root, 'pubring.kbx')}`,
      NODE_RELEASE_KEYRING_SHA256: options.keyringSha ?? sha('keyring'), METADATA_PATH: options.metadataPath ?? 'harness/staging/runtime/metadata.json',
      GCS_BUCKET: 's3-autonomous-upgrade-3', GCS_PUBLIC_BASE_URL: 'https://storage.googleapis.com/s3-autonomous-upgrade-3',
    },
  })
  return { root, result }
}

describe.skipIf(process.platform === 'win32')('publish-node-runtime-windows.sh, as a dry run', () => {
  it('publishes both Windows zips under the runtime manifest\'s win32 keys, with nodejs.org\'s archive root', () => {
    const { root, result } = fixture()
    expect(result.status, result.stderr).toBe(0)
    const doc = JSON.parse(readFileSync(join(root, 'out', 'metadata.json'), 'utf8'))
    for (const arch of ['x64', 'arm64']) {
      expect(doc.node[`win32-${arch}`]).toEqual({
        version: 'v22.0.0',
        url: `https://storage.googleapis.com/s3-autonomous-upgrade-3/harness/runtime/node/v22.0.0/node-v22.0.0-win-${arch}.zip`,
        sha256: sha(`zip ${arch}`), size: `zip ${arch}`.length, archiveRoot: `node-v22.0.0-win-${arch}`,
      })
    }
    // gpgv checks the list against the pinned keyring: the detached signature, then the signed file.
    expect(readFileSync(join(root, 'gpgv-args'), 'utf8').trim()).toMatch(/^--keyring \S+\/pubring\.kbx \S+\/SHASUMS256\.txt\.sig \S+\/SHASUMS256\.txt$/)
  })

  it('refuses a checksum list whose signature does not verify', () => {
    const { result } = fixture({ signed: false })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('does not carry a valid signature from a Node release key')
  })

  it('refuses a zip that does not match the signed list', () => {
    const { result } = fixture({ tamper: true })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('node-v22.0.0-win-arm64.zip does not match the signed SHASUMS256.txt')
  })

  it('refuses a keyring that is not the pinned one', () => {
    const { result } = fixture({ keyringSha: 'b'.repeat(64) })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('does not match its pinned sha256')
  })

  it('refuses a DRY_RUN that is not exactly 0 or 1, before any download', () => {
    const { result } = fixture({ dryRun: 'yes' })
    expect(result.status).toBe(2)
    expect(result.stderr).toContain('DRY_RUN must be 0 or 1')
  })

  // Final review R3-4: a typo such as harness/cli/metadata.json would rewrite the manifest every daemon polls.
  it('publishes only into a runtime manifest, production\'s or a staging prefix\'s', () => {
    for (const path of ['harness/cli/metadata.json', 'harness/pty/metadata.json', 'harness/staging/cli/metadata.json', 'harness/runtime/../cli/metadata.json']) {
      const { result } = fixture({ metadataPath: path })
      expect(result.status, path).toBe(2)
      expect(result.stderr).toContain('is not a runtime manifest')
    }
    for (const path of ['harness/runtime/metadata.json', 'harness/staging-dry-run/runtime/metadata.json']) {
      expect(fixture({ metadataPath: path }).result.status, path).toBe(0)
    }
  })

  it('refuses a signed list that has no checksum line for an archive', () => {
    const { result } = fixture({ dropArm64Line: true })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('has no checksum for node-v22.0.0-win-arm64.zip')
  })

  // The real upload path, against a bucket on disk (store/) that logs each call. Seeded objects hold their bytes; a
  // `fail` answers every lookup with that error; a `race` object appears, with its bytes, as our create-only copy lands.
  const ZIP = (arch: string) => `gs://s3-autonomous-upgrade-3/harness/runtime/node/v22.0.0/node-v22.0.0-win-${arch}.zip`
  const STORE = String.raw`import json, os, sys
root, args = sys.argv[1], sys.argv[2:]
seed = json.loads(os.environ.get('SEED', '{}'))
state_path = os.path.join(root, 'store.json')
store = json.load(open(state_path)) if os.path.exists(state_path) else {k: [1, v] for k, v in seed['objects'].items()}
def done(code=0, err=''):
    json.dump(store, open(state_path, 'w'))
    if err: sys.stderr.write(err + '\n')
    sys.exit(code)
flags = [a for a in args[2:] if a.startswith('--')]
pos = [a for a in args[2:] if not a.startswith('--')]
if seed.get('fail') and args[1] in ('ls', 'objects'):
    done(1, seed['fail'])
if args[:3] == ['storage', 'objects', 'describe']:
    url = args[3]
    if url not in store: done(1, 'ERROR: (gcloud.storage.objects.describe) %s not found: 404.' % url)
    if '--format=value(generation)' in flags: print(store[url][0])
    else: print(json.dumps({'generation': str(store[url][0]), 'size': len(store[url][1].encode())}))
    done()
if args[:2] == ['storage', 'ls']:
    if pos[0] not in store: done(1, 'ERROR: (gcloud.storage.ls) One or more URLs matched no objects.')
    print(pos[0]); done()
if args[:2] == ['storage', 'cat']:
    url, gen = pos[0].split('#')
    sys.stdout.write(store[url][1]); done()
if args[:2] == ['storage', 'cp']:
    src, dst = pos
    if src.startswith('gs://'):
        open(dst, 'w').write(store[src.split('#')[0]][1]); done()
    race = seed.get('race')
    if race and dst == race[0] and dst not in store:
        store[dst] = [5, race[1]]
    rewrite = seed.get('rewrite')
    if rewrite and dst == rewrite[0] and not store.get('rewritten'):
        store['rewritten'] = [0, '']
        store[dst] = [store.get(dst, [0])[0] + 1, rewrite[1]]
    match = [f.split('=', 1)[1] for f in flags if f.startswith('--if-generation-match=')]
    if match and int(match[0]) != store.get(dst, [0])[0]:
        done(1, 'ERROR: (gcloud.storage.cp) HTTPError 412: At least one of the pre-conditions you specified did not hold.')
    store[dst] = [store.get(dst, [0])[0] + 1, open(src).read()]
    done()
done(97, 'unexpected: %r' % args)
`
  const live = (seed: { objects?: Record<string, string>; fail?: string; race?: [string, string]; rewrite?: [string, string] } = {}) => ({
    dryRun: '0',
    gcloud: `SEED='${JSON.stringify({ objects: {}, ...seed })}' exec python3 -I - "$(dirname "$0")/.." "$@" <<'PY'\n${STORE}PY\n`,
  })
  const log = (root: string) => readFileSync(join(root, 'gcloud.log'), 'utf8')
  const stored = (root: string) => JSON.parse(readFileSync(join(root, 'store.json'), 'utf8')) as Record<string, [number, string]>
  const copiesTo = (root: string) => log(root).split('\n').filter((line) => / cp /.test(line) && / gs:\/\/\S+ --/.test(` ${line} --`) && !line.includes(' cp gs://'))

  it('aborts before any upload when a lookup fails for a reason other than not found', () => {
    const { root, result } = fixture(live({ fail: 'ERROR: Reauthentication failed' }))
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('Reauthentication failed')
    expect(copiesTo(root)).toEqual([])
  })

  it('aborts with nothing uploaded when a zip object already exists with other bytes', () => {
    const { root, result } = fixture(live({ objects: { [ZIP('x64')]: 'different bytes' } }))
    expect(result.status).toBe(1)
    expect(result.stderr).toContain(`${ZIP('x64')} already holds different bytes`)
    expect(copiesTo(root)).toEqual([])
    expect(stored(root)[ZIP('x64')][1]).toBe('different bytes')
  })

  it('skips an object already published with the same bytes, uploads the missing one create-only, and writes the manifest', () => {
    const { root, result } = fixture(live({ objects: { [ZIP('x64')]: 'zip x64' } }))
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain(`already uploaded: ${ZIP('x64')}`)
    const uploads = copiesTo(root).filter((line) => line.includes('.zip'))
    expect(uploads).toHaveLength(1)
    expect(uploads[0]).toContain('win-arm64.zip')
    expect(uploads[0]).toContain('--if-generation-match=0')
    expect(uploads[0]).toContain('--cache-control=public, max-age=31536000, immutable')
    const manifest = log(root).split('\n').filter((line) => line.includes('application/json'))
    expect(manifest).toHaveLength(1)
    expect(manifest[0]).toMatch(/--if-generation-match=0 .* gs:\/\/s3-autonomous-upgrade-3\/harness\/staging\/runtime\/metadata\.json$/)
  })

  // The Mac Node publisher writes this manifest too: when it writes between this run's read and its write, this run
  // reads the manifest again, keeps the Mac's entries and writes over the new generation (#5421).
  it('reads, merges and writes again when another publish wrote the manifest meanwhile', () => {
    const MANIFEST = 'gs://s3-autonomous-upgrade-3/harness/staging/runtime/metadata.json'
    const { root, result } = fixture(live({ rewrite: [MANIFEST, '{"node":{"darwin-arm64":{"version":"v22.0.0"}}}'] }))
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain('changed since it was read (generation 0): reading it again, try 2 of 3')
    expect(Object.keys(JSON.parse(stored(root)[MANIFEST][1]).node).sort()).toEqual(['darwin-arm64', 'win32-arm64', 'win32-x64'])
  })

  // #5413: one check before each versioned upload (scripts/gcs_put_once.py). A zip someone uploads with other bytes
  // between the check and the upload is never overwritten: the upload is create-only, and the bytes there are read.
  it('never overwrites a zip that appeared with other bytes after it was checked', () => {
    const { root, result } = fixture(live({ race: [ZIP('arm64'), 'their arm64'] }))
    expect(result.status).toBe(1)
    expect(result.stderr).toContain(`${ZIP('arm64')} already holds different bytes`)
    expect(stored(root)[ZIP('arm64')][1]).toBe('their arm64')
    expect(log(root)).not.toContain('application/json')
  })
})

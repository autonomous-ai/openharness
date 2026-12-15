import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

// The real script against a fake nodejs.org (file://), a fake keyring and a fake gpgv, in dry-run mode: no gcloud, no
// bucket. gpgv's own verification is gpg's; what is checked is what the script hands it and does with its answer.
const script = join(process.cwd(), '..', 'desktop', 'scripts', 'publish-managed-node-runtime.sh')
const sha = (bytes: string) => createHash('sha256').update(bytes).digest('hex')
const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

// The fake gpgv passes only for the pinned keyring's bytes, the detached signature and then the signed list, and fails
// on a signature that says BAD, as gpgv does for a list someone changed.
const GPGV = `#!/bin/sh
echo "$@" > "$(dirname "$0")/../gpgv-args"
[ "$1" = --keyring ] && [ "$(cat "$2")" = keyring ] || exit 2
case "$3" in */SHASUMS256.txt.sig) ;; *) exit 2;; esac
case "$4" in */SHASUMS256.txt) ;; *) exit 2;; esac
grep -q BAD "$3" && exit 1
exit 0
`

function run(env: Record<string, string> = {}, options: { signature?: string; gpgv?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'harness-node-unix-'))
  dirs.push(root)
  const dist = join(root, 'dist', 'v24.0.0')
  mkdirSync(dist, { recursive: true })
  const lines = ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64'].map((target) => {
    const name = `node-v24.0.0-${target}.tar.gz`
    writeFileSync(join(dist, name), `tar ${target}`)
    return `${sha(`tar ${target}`)}  ${name}`
  })
  writeFileSync(join(dist, 'SHASUMS256.txt'), lines.join('\n') + '\n')
  writeFileSync(join(dist, 'SHASUMS256.txt.sig'), options.signature ?? 'signature')
  writeFileSync(join(root, 'pubring.kbx'), 'keyring')
  const bin = join(root, 'bin')
  mkdirSync(bin)
  let path = `${bin}:${process.env.PATH}`
  if (options.gpgv === false) {
    // Only what the script needs before it looks for gpgv, so a gpgv on the machine (as on CI's runner) is not found.
    for (const command of ['curl', 'shasum', 'python3']) {
      const found = spawnSync('/bin/sh', ['-c', `command -v ${command}`], { encoding: 'utf8' }).stdout.trim()
      symlinkSync(found, join(bin, command))
    }
    path = bin
  } else {
    writeFileSync(join(bin, 'gpgv'), GPGV)
    chmodSync(join(bin, 'gpgv'), 0o755)
  }
  const withoutMetadataPath = { ...process.env }
  delete withoutMetadataPath.METADATA_PATH
  const result = spawnSync('/bin/bash', [script, '24.0.0'], {
    encoding: 'utf8',
    env: {
      ...withoutMetadataPath, PATH: path, DRY_RUN: '1', NODE_DIST_BASE: `file://${join(root, 'dist')}`,
      NODE_RELEASE_KEYRING_URL: `file://${join(root, 'pubring.kbx')}`, NODE_RELEASE_KEYRING_SHA256: sha('keyring'), ...env,
    },
  })
  return Object.assign(result, { root })
}

describe.skipIf(process.platform === 'win32')('publish-managed-node-runtime.sh, as a dry run', () => {
  it('defaults to the staging manifest', () => {
    const result = run()
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain('harness/staging/runtime/metadata.json')
    expect(result.stdout).not.toContain('harness/runtime/metadata.json')
    expect(result.stdout).toContain('harness/runtime/node/v24.0.0/node-v24.0.0-linux-x64.tar.gz')
  })

  it('writes production only through an explicit METADATA_PATH', () => {
    const result = run({ METADATA_PATH: 'harness/runtime/metadata.json' })
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain('harness/runtime/metadata.json')
    expect(result.stdout).not.toContain('harness/staging')
  })

  it('refuses a DRY_RUN that is not exactly 0 or 1', () => {
    const result = run({ DRY_RUN: 'yes' })
    expect(result.status).toBe(2)
    expect(result.stderr).toContain('DRY_RUN must be 0 or 1')
  })

  // #5422: the tarballs' checksums are only as good as the list they come from, so the list's signature is checked first.
  it('checks the signed list against the pinned keyring: the detached signature, then the signed file', () => {
    const result = run()
    expect(result.status, result.stderr).toBe(0)
    expect(readFileSync(join(result.root, 'gpgv-args'), 'utf8').trim()).toMatch(/^--keyring \S+\/pubring\.kbx \S+\/SHASUMS256\.txt\.sig \S+\/SHASUMS256\.txt$/)
  })

  it('refuses a checksum list whose signature does not verify, before any archive', () => {
    const result = run({}, { signature: 'BAD signature' })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('error: SHASUMS256.txt does not carry a valid signature from a Node release key')
    expect(result.stdout).not.toContain('would upload')
  })

  it('refuses a keyring that is not the pinned one', () => {
    const result = run({ NODE_RELEASE_KEYRING_SHA256: 'b'.repeat(64) })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('does not match its pinned sha256')
    expect(result.stdout).not.toContain('would upload')
  })

  it('stops before any download when gpgv is not there', () => {
    const result = run({}, { gpgv: false })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('gpgv is required to check Node\'s signed SHASUMS256; install GnuPG')
    expect(result.stdout).not.toContain('would upload')
  })
})

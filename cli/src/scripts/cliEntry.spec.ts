import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

// cli-entry.mjs writes the `cli` entry of a CLI manifest, as one document, for upload-cli.sh, publish-cli-staging.sh and
// fake-cdn.sh (docs/plans/2026-11-27-windows-follower-ram-design.md section 4). Merging it into the bucket's manifest
// is scripts/gcs_manifest.py's (#5421).
const script = join(process.cwd(), 'scripts', 'cli-entry.mjs')
const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

const base = [
  'cli', '1.2.3',
  'https://cdn.example/harness/cli/1.2.3/cli.js', 'a'.repeat(64), '2100000',
  'https://cdn.example/harness/cli/1.2.3/notify.mjs', 'b'.repeat(64), '5000',
]
const inbox = ['https://cdn.example/harness/cli/1.2.3/inbox.mjs', 'c'.repeat(64), '99000']
const cliEntry = {
  version: '1.2.3',
  cli: { url: 'https://cdn.example/harness/cli/1.2.3/cli.js', sha256: 'a'.repeat(64), size: 2100000 },
  notify: { url: 'https://cdn.example/harness/cli/1.2.3/notify.mjs', sha256: 'b'.repeat(64), size: 5000 },
}

function entry(args: string[]) {
  const dir = mkdtempSync(join(tmpdir(), 'harness-cli-entry-'))
  dirs.push(dir)
  const dst = join(dir, 'cli.json')
  const run = spawnSync(process.execPath, [script, dst, ...args], { encoding: 'utf8' })
  return { run, dst }
}

describe('cli-entry.mjs', () => {
  it('writes inbox beside cli and notify when given its url, sha256 and size', () => {
    const { run, dst } = entry([...base, ...inbox])
    expect(run.status, run.stderr).toBe(0)
    expect(JSON.parse(readFileSync(dst, 'utf8'))).toEqual({
      cli: { ...cliEntry, inbox: { url: inbox[0], sha256: inbox[1], size: 99000 } },
    })
  })

  it('writes no inbox without those arguments, as before', () => {
    const { run, dst } = entry(base)
    expect(run.status, run.stderr).toBe(0)
    expect(JSON.parse(readFileSync(dst, 'utf8'))).toEqual({ cli: cliEntry })
  })

  it('refuses one or two of the inbox arguments, and writes nothing', () => {
    for (const extra of [inbox.slice(0, 1), inbox.slice(0, 2)]) {
      const { run, dst } = entry([...base, ...extra])
      expect(run.status).toBe(2)
      expect(run.stderr).toMatch(/^usage: cli-entry\.mjs /)
      expect(existsSync(dst)).toBe(false)
    }
  })
})

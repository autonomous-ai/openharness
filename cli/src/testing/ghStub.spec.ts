import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { writeDaemonStubs } from './daemonStubs.js'
import { GH_FORBIDDEN_MESSAGE } from './ghStub.js'

describe('the gh an end-to-end daemon finds', () => {
  it('refuses with a clear message and a non-zero exit, and the e2e harness and a stack write it into the daemon\'s bin folder', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'gh-stub-'))
    try {
      const bin = join(dir, 'bin')
      mkdirSync(bin)
      await writeDaemonStubs(bin, dir, dir)
      const run = spawnSync(join(bin, 'gh'), ['search', 'issues'], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin' } })
      expect(run.status).not.toBe(0)
      expect(run.stderr.trim()).toBe(GH_FORBIDDEN_MESSAGE)
      // Both daemons under test take their stubs from the one writer, into the folder first on their PATH.
      expect(readFileSync(join(__dirname, '../../e2e/harness/daemon.ts'), 'utf8')).toContain('await writeDaemonStubs(dirs.bin, ')
      expect(readFileSync(join(__dirname, 'stackDaemonEnv.ts'), 'utf8')).toContain('await writeDaemonStubs(stubs, ')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})

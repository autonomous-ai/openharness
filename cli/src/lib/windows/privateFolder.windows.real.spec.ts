/**
 * A handoff's folder in a project made owner-only by the real icacls and whoami (#4946). The temp folder is in the
 * profile, owner-only already, so the test opens its parent to Users first, as a repository on a second drive is: a
 * folder and a file written there before the fix inherit that, and lose it. A Mac or Linux run would prove nothing;
 * privateFolder.spec.ts holds the commands and the failures.
 */
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { afterEach, describe, expect, it } from 'vitest'
import { runGuestCommand } from '../guestRunner.js'
import { powershellPath, systemProgram } from './powershell.js'
import { privateFolders } from './privateFolder.js'

const USERS = 'S-1-5-32-545', EVERYONE = 'S-1-1-0', AUTHENTICATED_USERS = 'S-1-5-11'

/** Every account [path]'s access list names, by SID. */
async function grantees(path: string): Promise<string[]> {
  const script = `(Get-Acl -LiteralPath $env:ACL_PATH).Access | ForEach-Object { $_.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value }`
  // The path through the environment, never inside the script's text.
  process.env.ACL_PATH = path
  const run = await runGuestCommand(powershellPath(), ['-NoProfile', '-NonInteractive', '-Command', script], { timeoutMs: 30_000 })
  expect(run.code).toBe(0)
  return run.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
}

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

describe.runIf(process.platform === 'win32')('a handoff folder made private on Windows', () => {
  it('a folder and a file an earlier release left open to Users lose that; the owner still reads and writes', async () => {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'private-folder-')))
    roots.push(root)
    const repo = join(root, 'repo'), folder = join(repo, '.harness', 'handoff')
    mkdirSync(repo)
    const opened = await runGuestCommand(systemProgram('icacls.exe'), [repo, '/grant', `*${USERS}:(OI)(CI)R`], { timeoutMs: 30_000 })
    expect(opened.code).toBe(0)
    mkdirSync(folder, { recursive: true })
    const old = join(folder, 'agent-before-the-fix.md')
    writeFileSync(old, 'written before the fix\n')
    expect(await grantees(old)).toContain(USERS)

    const logs: string[] = []
    await privateFolders({ runner: runGuestCommand, log: (line) => logs.push(line), now: () => performance.now() })(folder)

    for (const path of [folder, old]) {
      const sids = await grantees(path)
      for (const open of [USERS, EVERYONE, AUTHENTICATED_USERS]) expect(sids, path).not.toContain(open)
    }
    expect(readFileSync(old, 'utf8')).toBe('written before the fix\n')
    const fresh = join(folder, 'agent-after-the-fix.md')
    writeFileSync(fresh, 'written after\n')
    expect(readFileSync(fresh, 'utf8')).toBe('written after\n')
    expect(await grantees(fresh)).not.toContain(USERS)
    expect(logs).toHaveLength(1)
    expect(logs[0]).toMatch(/^\[handoff\] private folder · whoami \d+ ms · icacls \d+ ms$/)
  })

  it('what it costs a handoff: the first in a process reads whoami too', async () => {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'private-folder-')))
    roots.push(root)
    const folder = join(root, 'handoff')
    mkdirSync(folder)
    const logs: string[] = []
    const make = privateFolders({ runner: runGuestCommand, log: (line) => logs.push(line), now: () => performance.now() })
    for (let i = 0; i < 6; i += 1) await make(folder)
    // For the pull request: the first call (whoami + icacls), then five more (icacls alone).
    console.log(`[handoff-acl-timing] ${logs.join(' | ')}`)
    expect(logs).toHaveLength(6)
    expect(logs.slice(1).every((line) => line.includes('whoami 0 ms'))).toBe(true)
  })
})

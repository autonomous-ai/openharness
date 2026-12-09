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
import { HANDOFF_DEADLINE_MS } from '../handoffAuthority.js'
import { systemProgram } from './powershell.js'
import { privateFolders } from './privateFolder.js'

/** Who may open [path], as icacls saves its access list (the way privateFolder.ts reads it back): every entry but a
 *  deny one, by its trustee, a SID or SDDL's alias for it. */
async function grantees(path: string): Promise<string[]> {
  const saved = join(tmpdir(), `grantees-${process.pid}-${Math.random().toString(16).slice(2)}.txt`)
  try {
    const run = await runGuestCommand(systemProgram('icacls.exe'), [path, '/save', saved], { timeoutMs: 30_000 })
    expect(run.code).toBe(0)
    const sddl = readFileSync(saved, 'utf16le').split(/\r?\n/)[1] ?? ''
    return [...sddl.matchAll(/\(([^()]*)\)/g)].map(([, ace]) => ace!.split(';')).filter(([type]) => !type!.endsWith('D'))
      .map((fields) => fields[5]!)
  } finally {
    rmSync(saved, { force: true })
  }
}
/** Users, Everyone and Authenticated Users, by SID and by SDDL's alias. */
const OPEN = ['S-1-5-32-545', 'BU', 'S-1-1-0', 'WD', 'S-1-5-11', 'AU']

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

describe.runIf(process.platform === 'win32')('a handoff folder made private on Windows', () => {
  it('a folder and a file an earlier release left open to Users lose that; the owner still reads and writes', async () => {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'private-folder-')))
    roots.push(root)
    const repo = join(root, 'repo'), folder = join(repo, '.harness', 'handoff')
    mkdirSync(repo)
    const opened = await runGuestCommand(systemProgram('icacls.exe'), [repo, '/grant', '*S-1-5-32-545:(OI)(CI)R'], { timeoutMs: 30_000 })
    expect(opened.code).toBe(0)
    mkdirSync(folder, { recursive: true })
    const old = join(folder, 'agent-before-the-fix.md')
    writeFileSync(old, 'written before the fix\n')
    expect(await grantees(old)).toEqual(expect.arrayContaining(['BU']))

    const logs: string[] = []
    await privateFolders({ runner: runGuestCommand, log: (line) => logs.push(line), now: () => performance.now() })(folder,
      performance.now() + HANDOFF_DEADLINE_MS)

    for (const path of [folder, old]) {
      const sids = await grantees(path)
      for (const open of OPEN) expect(sids, path).not.toContain(open)
    }
    expect(readFileSync(old, 'utf8')).toBe('written before the fix\n')
    const fresh = join(folder, 'agent-after-the-fix.md')
    writeFileSync(fresh, 'written after\n')
    expect(readFileSync(fresh, 'utf8')).toBe('written after\n')
    for (const open of OPEN) expect(await grantees(fresh)).not.toContain(open)
    expect(logs).toHaveLength(1)
    expect(logs[0]).toMatch(/^\[handoff\] private folder · whoami \d+ ms · icacls \d+ ms · read back \d+ ms$/)
  })

  it('what it costs a handoff: icacls on a folder holding 0, 500 and 2,000 files, to set its bound', async () => {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'private-folder-')))
    roots.push(root)
    const logs: string[] = []
    const make = privateFolders({ runner: runGuestCommand, log: (line) => logs.push(line), now: () => performance.now() })
    const costs: string[] = []
    for (const count of [0, 0, 500, 2_000]) {
      const folder = join(root, `handoff-${costs.length}`)
      mkdirSync(folder)
      for (let i = 0; i < count; i += 1) writeFileSync(join(folder, `.stage-${i}`), 'x')
      // icacls alone, unbounded but for 30 s: what the 2 s bound has to cover.
      const started = performance.now()
      const raw = await runGuestCommand(systemProgram('icacls.exe'), [folder, '/inheritance:r', '/grant:r', '*S-1-5-18:(OI)(CI)F'],
        { timeoutMs: 30_000 })
      const icaclsMs = Math.round(performance.now() - started)
      expect(raw.code).toBe(0)
      // Then as a handoff runs it, on the same files, made open again first.
      expect((await runGuestCommand(systemProgram('icacls.exe'), [folder, '/reset', '/T', '/Q'], { timeoutMs: 30_000 })).code).toBe(0)
      // With the whole of a request's time: what a handoff that reaches the folder at once would have.
      const outcome = await make(folder, performance.now() + HANDOFF_DEADLINE_MS).then(() => logs.at(-1)!.replace('[handoff] private folder · ', ''), (error: Error) => `${error.message} ${logs.at(-1)}`)
      costs.push(`${count} files: icacls ${icaclsMs} ms; handoff ${outcome}`)
    }
    // For the pull request.
    console.log(`[handoff-acl-timing] ${costs.join(' | ')}`)
    // A handoff's folder keeps two files a handoff once its stages are removed (#4959): 2,000 files is some thousand
    // handoffs in one project. Each fits the budget.
    for (const line of costs) expect(line).not.toContain('HANDOFF_UNAVAILABLE')
  })
})

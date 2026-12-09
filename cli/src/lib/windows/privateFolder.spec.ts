import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { GuestRunOptions, GuestRunResult } from '../guestRunner.js'
import { HandoffError } from '../handoffAuthority.js'
import { systemProgram } from './powershell.js'
import { PRIVATE_FOLDERS_KEPT, exactlyPrivate, privateFolders } from './privateFolder.js'

/** What removing the saved list throws, when a test says so: a scanner holding the file. */
const removal = vi.hoisted(() => ({ throws: undefined as Error | undefined }))
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>()
  return { ...fs, rmSync: (...args: Parameters<typeof fs.rmSync>) => { if (removal.throws) throw removal.throws; fs.rmSync(...args) } }
})

const SID = 'S-1-5-21-1111111111-2222222222-3333333333-1001'
const ADMIN = 'S-1-5-21-1111111111-2222222222-3333333333-500'
const FOLDER = 'D:\\src\\repo\\.harness\\handoff'
/** What the request has left when the handoff reaches the folder. */
const LEFT = 3_000
/** What icacls /save writes for a folder made private: protected, the owner, SYSTEM and Administrators. */
const PRIVATE_SDDL = `D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;${SID})`
type Call = { command: string; args: readonly string[]; options?: GuestRunOptions }
/** What a command answers, and after how long: by default whoami 40 ms, icacls 60 ms, the read back 30 ms. */
type Answer = GuestRunResult & { ms?: number }
const whoamiOk: Answer = { code: 0, stdout: `"host\\person","${SID}"\r\n`, stderr: '' }
const ok: Answer = { code: 0, stdout: 'processed file', stderr: '' }

function rig(answers: Record<string, Answer[]>,
  { keys = {}, sddl = PRIVATE_SDDL, log }: { keys?: Record<string, string>; sddl?: string; log?: (line: string) => void } = {}) {
  const calls: Call[] = [], logs: string[] = []
  let clock = 0
  const inner = privateFolders({
    key: (path) => keys[path] ?? `key-${calls.length}`,
    runner: async (command, args, options) => {
      calls.push({ command, args, options })
      const kind = command.endsWith('whoami.exe') ? 'whoami' : args.includes('/save') ? 'save' : 'icacls'
      const queue = answers[kind] ?? [ok]
      const { ms, ...answer } = queue.length > 1 ? queue.shift()! : queue[0]!
      clock += ms ?? { whoami: 40, icacls: 60, save: 30 }[kind]
      // As icacls /save does: UTF-16, the folder's name, then its SDDL.
      if (kind === 'save' && answer.code === 0) writeFileSync(args[2]!, `${args[0]}\r\n${sddl}\r\n`, 'utf16le')
      return answer
    },
    log: log ?? ((line) => logs.push(line)),
    now: () => clock,
  })
  const make = (path: string) => inner(path, clock + LEFT)
  const ran = (kind: 'whoami' | 'icacls' | 'save') => calls.filter(({ command, args }) =>
    kind === 'whoami' ? command.endsWith('whoami.exe') : command.endsWith('icacls.exe') && args.includes('/save') === (kind === 'save'))
  return { make, calls, logs, ran }
}

describe('privateFolders', () => {
  it('grants the folder to its owner by SID, SYSTEM and Administrators only, inheritance from above removed, and reads it back', async () => {
    const { make, calls, logs } = rig({ whoami: [whoamiOk] })
    await make(FOLDER)
    // Each command bounded by what the request has left after the ones before it.
    expect(calls).toEqual([
      { command: systemProgram('whoami.exe'), args: ['/user', '/fo', 'csv', '/nh'], options: { timeoutMs: LEFT } },
      { command: systemProgram('icacls.exe'), args: [FOLDER, '/inheritance:r', '/grant:r', `*${SID}:(OI)(CI)F`, '*S-1-5-18:(OI)(CI)F',
        '*S-1-5-32-544:(OI)(CI)F'], options: { timeoutMs: LEFT - 40 } },
      { command: systemProgram('icacls.exe'), args: [FOLDER, '/save', expect.stringMatching(/harness-acl-[0-9a-f-]+\.txt$/)],
        options: { timeoutMs: LEFT - 100 } },
    ])
    expect(logs).toEqual(['[handoff] private folder · whoami 40 ms · icacls 60 ms · read back 30 ms'])
  })

  it('reads the owner once a process', async () => {
    const { make, ran, logs } = rig({ whoami: [whoamiOk] })
    await make(FOLDER); await make(`${FOLDER}2`)
    expect(ran('whoami')).toHaveLength(1)
    expect(logs.at(-1)).toBe('[handoff] private folder · whoami 0 ms · icacls 60 ms · read back 30 ms')
  })

  it('makes a folder private once a process: the same folder again runs nothing, one made anew runs icacls again', async () => {
    const keys: Record<string, string> = { [FOLDER]: '1:42' }
    const { make, ran, logs } = rig({ whoami: [whoamiOk] }, { keys })
    await make(FOLDER); await make(FOLDER)
    expect(ran('icacls')).toHaveLength(1)
    expect(logs).toHaveLength(1)
    // Removed and made again (another file id): it inherits its parent's access again.
    keys[FOLDER] = '1:43'
    await make(FOLDER)
    expect(ran('icacls')).toHaveLength(2)
  })

  it('a folder it could not make private is tried again by the next handoff', async () => {
    const { make, ran } = rig({ whoami: [whoamiOk], icacls: [{ code: 5, stdout: '', stderr: '' }, ok] }, { keys: { [FOLDER]: '1:42' } })
    await expect(make(FOLDER)).rejects.toBeInstanceOf(HandoffError)
    await make(FOLDER)
    expect(ran('icacls')).toHaveLength(2)
  })

  it('remembers a bounded number of folders', async () => {
    const keys = Object.fromEntries(Array.from({ length: PRIVATE_FOLDERS_KEPT + 1 }, (_, i) => [`${FOLDER}${i}`, `1:${i}`]))
    const { make, ran } = rig({ whoami: [whoamiOk] }, { keys })
    for (let i = 0; i <= PRIVATE_FOLDERS_KEPT; i += 1) await make(`${FOLDER}${i}`)
    // The first one was let go to keep the bound: it runs icacls again.
    await make(`${FOLDER}0`)
    expect(ran('icacls')).toHaveLength(PRIVATE_FOLDERS_KEPT + 2)
  })

  it.each([
    ['WHOAMI_FAILED', { whoami: [{ code: 1, stdout: '', stderr: 'denied' }] }],
    ['WHOAMI_FAILED', { whoami: [{ code: 0, stdout: 'not a csv line', stderr: '' }] }],
    ['WHOAMI_FAILED', { whoami: [{ code: null, stdout: '', stderr: 'spawn ENOENT' }] }],
    ['WHOAMI_TIMEOUT', { whoami: [{ code: null, stdout: '', stderr: '', ms: LEFT }] }],
    ['ICACLS_FAILED', { whoami: [whoamiOk], icacls: [{ code: 5, stdout: '', stderr: `${FOLDER}: Access is denied.` }] }],
    ['ICACLS_FAILED', { whoami: [whoamiOk], icacls: [{ code: null, stdout: '', stderr: 'spawn ENOENT' }] }],
    ['ICACLS_TIMEOUT', { whoami: [whoamiOk], icacls: [{ code: null, stdout: '', stderr: '', ms: LEFT - 40 }] }],
    // Killed at its bound after it printed something: still a timeout.
    ['ICACLS_TIMEOUT', { whoami: [whoamiOk], icacls: [{ code: null, stdout: 'processed 10 files', stderr: 'partial', ms: LEFT - 40 }] }],
    ['ICACLS_FAILED', { whoami: [whoamiOk], save: [{ code: 5, stdout: '', stderr: '' }] }],
    // The request had no time left for icacls: it does not run.
    ['ICACLS_TIMEOUT', { whoami: [{ ...whoamiOk, ms: LEFT }] }],
  ] as const)('holds on %s, its log naming the code and no path', async (code, answers) => {
    const { make, logs } = rig(structuredClone(answers) as unknown as Record<string, Answer[]>)
    await expect(make(FOLDER)).rejects.toEqual(new HandoffError('HANDOFF_UNAVAILABLE'))
    expect(logs).toEqual([`[handoff] private folder · ${code}`])
    expect(logs.join('\n')).not.toContain('src')
  })

  it('a command the request has no time left for does not run', async () => {
    const { make, ran } = rig({ whoami: [{ ...whoamiOk, ms: LEFT }] })
    await expect(make(FOLDER)).rejects.toBeInstanceOf(HandoffError)
    expect(ran('icacls')).toEqual([])
  })

  it.each([
    // The fix review's three, each to be held.
    ['a quoted parenthesis in a condition', `D:P(XD;;FA;;;S-1-5-21-9-9-9-2002;(@User.x == "("))(A;;FA;;;WD)(XD;;FA;;;S-1-5-21-9-9-9-2002;(@User.y == ")"))`],
    ['a NULL DACL', 'D:PNO_ACCESS_CONTROL'],
    ['a D: inside a SACL, no DACL', 'O:BAG:SYS:(RA;;;;;WD;("x",TS,0,"D:P"))'],
    ['a conditional entry before Users', `D:PAI(XA;OICI;FA;;;WD;(Member_of {SID(BA)}))(A;OICI;FA;;;BU)(A;OICI;FA;;;${SID})`],
    ['another account, an explicit entry left in place', `${PRIVATE_SDDL}(A;OICI;FR;;;S-1-5-21-9-9-9-2002)`],
    ['Users', 'D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FR;;;BU)'],
    ['inheritance not removed', `D:AI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;${SID})`],
    ['the owner missing', 'D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)'],
    ['an entry with other rights', `D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FR;;;${SID})`],
    ['a SACL after it', `${PRIVATE_SDDL}S:(AU;SA;FA;;;WD)`],
    ['LA for an owner not RID 500', 'D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;LA)'],
    ['nothing', ''],
  ])('holds when the folder read back is not exactly what it set: %s', async (_case, sddl) => {
    const { make, logs } = rig({ whoami: [whoamiOk] }, { sddl })
    await expect(make(FOLDER)).rejects.toEqual(new HandoffError('HANDOFF_UNAVAILABLE'))
    expect(logs.at(-1)).toBe('[handoff] private folder · ACL_OPEN')
  })

  it('the built-in Administrator (RID 500), whom SDDL writes LA, is its own owner', async () => {
    const { make, logs } = rig({ whoami: [{ code: 0, stdout: `"host\\Administrator","${ADMIN}"\r\n`, stderr: '' }] },
      { sddl: 'D:P(A;OICI;FA;;;LA)(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)' })
    await make(FOLDER)
    expect(logs.at(-1)).toMatch(/· read back 30 ms$/)
  })

  it('reads an access list as exactly the three entries it set, in any order, P or PAI', () => {
    expect(exactlyPrivate(PRIVATE_SDDL, SID)).toBe(true)
    expect(exactlyPrivate(`D:P(A;OICI;FA;;;${SID})(A;OICI;FA;;;BA)(A;OICI;FA;;;SY)`, SID)).toBe(true)
    expect(exactlyPrivate(`D:PAR(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;${SID})`, SID)).toBe(false)
    expect(exactlyPrivate(`D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;${SID})(A;OICI;FA;;;SY)`, SID)).toBe(false)
    expect(exactlyPrivate(`D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;SY)(A;OICI;FA;;;${SID})`, SID)).toBe(false)
  })

  it.each([
    ['EBUSY', Object.assign(new Error('busy'), { code: 'EBUSY' })],
    ['ERROR', new Error('no code')],
  ])('a saved list it cannot remove (a scanner holding it) does not change the outcome, and says %s', async (code, error) => {
    removal.throws = error
    try {
      const { make, logs } = rig({ whoami: [whoamiOk] })
      await make(FOLDER)
      expect(logs).toEqual([`[handoff] private folder · saved list not removed · ${code}`,
        '[handoff] private folder · whoami 40 ms · icacls 60 ms · read back 30 ms'])
    } finally {
      removal.throws = undefined
    }
  })

  it('with two failures the last line is the cause: an unreadable list, then its removal failing', async () => {
    removal.throws = Object.assign(new Error('busy'), { code: 'EBUSY' })
    try {
      // Every command answers 0, but the save wrote no file.
      const logs: string[] = []
      const make = privateFolders({ key: () => '1:42', runner: async () => whoamiOk, log: (line) => logs.push(line), now: () => 0 })
      await expect(make(FOLDER, LEFT)).rejects.toBeInstanceOf(HandoffError)
      expect(logs).toEqual(['[handoff] private folder · saved list not removed · EBUSY', '[handoff] private folder · ACL_UNREADABLE'])
    } finally {
      removal.throws = undefined
    }
  })

  it('a saved list holding only the folder name is not what it set', async () => {
    const logs: string[] = []
    const make = privateFolders({ key: () => '1:42', log: (line) => logs.push(line), now: () => 0,
      runner: async (_command, args) => { if (args.includes('/save')) writeFileSync(args[2]!, FOLDER, 'utf16le'); return whoamiOk } })
    await expect(make(FOLDER, LEFT)).rejects.toBeInstanceOf(HandoffError)
    expect(logs).toEqual(['[handoff] private folder · ACL_OPEN'])
  })

  it('by default knows a folder by its file id: the same folder once, another one made in its place again', async () => {
    const root = mkdtempSync(join(tmpdir(), 'private-folder-')), folder = join(root, 'handoff')
    try {
      mkdirSync(folder)
      let saves = 0
      const make = privateFolders({ log: () => {}, now: () => 0, runner: async (_command, args) => {
        if (args.includes('/save')) { saves += 1; writeFileSync(args[2]!, `${folder}\r\n${PRIVATE_SDDL}\r\n`, 'utf16le') }
        return whoamiOk
      } })
      await make(folder, LEFT); await make(folder, LEFT)
      expect(saves).toBe(1)
      rmSync(folder, { recursive: true }); mkdirSync(join(root, 'other')); mkdirSync(folder)
      await make(folder, LEFT)
      expect(saves).toBe(2)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('holds when the folder cannot be read, before anything runs', async () => {
    const logs: string[] = [], called: string[] = []
    const make = privateFolders({ key: () => { throw new Error('ENOENT') }, runner: async (command) => { called.push(command); return ok },
      log: (line) => logs.push(line), now: () => 0 })
    await expect(make(FOLDER, LEFT)).rejects.toEqual(new HandoffError('HANDOFF_UNAVAILABLE'))
    expect(called).toEqual([])
    expect(logs).toEqual(['[handoff] private folder · FOLDER_UNREADABLE'])
  })

  it('a runner that throws is a failure like any other, held and logged', async () => {
    const logs: string[] = []
    const make = privateFolders({ key: () => '1:42', runner: async () => { throw new Error('spawn EACCES') }, log: (line) => logs.push(line),
      now: () => 0 })
    await expect(make(FOLDER, LEFT)).rejects.toEqual(new HandoffError('HANDOFF_UNAVAILABLE'))
    expect(logs).toEqual(['[handoff] private folder · WHOAMI_FAILED'])
  })

  it('an error that is not its own passes through unchanged', async () => {
    const { make } = rig({ whoami: [whoamiOk] }, { log: () => { throw new Error('log down') } })
    await expect(make(FOLDER)).rejects.toThrow('log down')
  })

  it('a failed owner read is not kept: the next one reads it again', async () => {
    const { make, ran } = rig({ whoami: [{ code: 1, stdout: '', stderr: '' }, whoamiOk] })
    await expect(make(FOLDER)).rejects.toBeInstanceOf(HandoffError)
    await make(FOLDER)
    expect(ran('whoami')).toHaveLength(2)
  })
})

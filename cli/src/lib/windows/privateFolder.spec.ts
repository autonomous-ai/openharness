import { writeFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'

/** What removing the saved list throws, when a test says so: a scanner holding the file. */
const removal = vi.hoisted(() => ({ throws: undefined as Error | undefined }))
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>()
  return { ...fs, rmSync: (...args: Parameters<typeof fs.rmSync>) => { if (removal.throws) throw removal.throws; fs.rmSync(...args) } }
})
import type { GuestRunOptions, GuestRunResult } from '../guestRunner.js'
import { HandoffError } from '../handoffAuthority.js'
import { systemProgram } from './powershell.js'
import { PRIVATE_FOLDERS_KEPT, PRIVATE_FOLDER_BUDGET_MS, privateFolders, sddlAllowed } from './privateFolder.js'

const SID = 'S-1-5-21-1111111111-2222222222-3333333333-1001'
const FOLDER = 'D:\\src\\repo\\.harness\\handoff'
/** What icacls /save writes for a folder made private: protected, the owner, SYSTEM and Administrators. */
const PRIVATE_SDDL = `D:PAI(A;OICI;FA;;;${SID})(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)`
type Call = { command: string; args: readonly string[]; options?: GuestRunOptions }
/** What a command answers, and after how long: by default whoami 40 ms, icacls 60 ms, the read back 30 ms. */
type Answer = GuestRunResult & { ms?: number }
const whoamiOk: Answer = { code: 0, stdout: `"host\\person","${SID}"\r\n`, stderr: '' }
const ok: Answer = { code: 0, stdout: 'processed file', stderr: '' }

function rig(answers: Record<string, Answer[]>, { keys = {}, sddl = PRIVATE_SDDL }: { keys?: Record<string, string>; sddl?: string } = {}) {
  const calls: Call[] = [], logs: string[] = []
  let clock = 0
  const make = privateFolders({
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
    log: (line) => logs.push(line),
    now: () => clock,
  })
  const ran = (kind: 'whoami' | 'icacls' | 'save') => calls.filter(({ command, args }) =>
    kind === 'whoami' ? command.endsWith('whoami.exe') : command.endsWith('icacls.exe') && args.includes('/save') === (kind === 'save'))
  return { make, calls, logs, ran }
}

describe('privateFolders', () => {
  it('grants the folder to its owner by SID, SYSTEM and Administrators only, inheritance from above removed, and reads it back', async () => {
    const { make, calls, logs } = rig({ whoami: [whoamiOk] })
    await make(FOLDER)
    // The three share one budget: each gets what the ones before it left (whoami 40 ms, icacls 60 ms).
    expect(calls).toEqual([
      { command: systemProgram('whoami.exe'), args: ['/user', '/fo', 'csv', '/nh'], options: { timeoutMs: PRIVATE_FOLDER_BUDGET_MS } },
      { command: systemProgram('icacls.exe'), args: [FOLDER, '/inheritance:r', '/grant:r', `*${SID}:(OI)(CI)F`, '*S-1-5-18:(OI)(CI)F',
        '*S-1-5-32-544:(OI)(CI)F'], options: { timeoutMs: PRIVATE_FOLDER_BUDGET_MS - 40 } },
      { command: systemProgram('icacls.exe'), args: [FOLDER, '/save', expect.stringMatching(/harness-acl-[0-9a-f-]+\.txt$/)],
        options: { timeoutMs: PRIVATE_FOLDER_BUDGET_MS - 100 } },
    ])
    // Within the request's 5 s (HANDOFF_DEADLINE_MS), with room for the rest of the handoff.
    expect(PRIVATE_FOLDER_BUDGET_MS).toBeLessThan(5_000)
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
    ['WHOAMI_TIMEOUT', { whoami: [{ code: null, stdout: '', stderr: '', ms: PRIVATE_FOLDER_BUDGET_MS }] }],
    ['ICACLS_FAILED', { whoami: [whoamiOk], icacls: [{ code: 5, stdout: '', stderr: `${FOLDER}: Access is denied.` }] }],
    ['ICACLS_FAILED', { whoami: [whoamiOk], icacls: [{ code: null, stdout: '', stderr: 'spawn ENOENT' }] }],
    ['ICACLS_TIMEOUT', { whoami: [whoamiOk], icacls: [{ code: null, stdout: '', stderr: '', ms: PRIVATE_FOLDER_BUDGET_MS - 40 }] }],
    // Killed at its bound after it printed something: still a timeout.
    ['ICACLS_TIMEOUT', { whoami: [whoamiOk], icacls: [{ code: null, stdout: 'processed 10 files', stderr: 'partial', ms: PRIVATE_FOLDER_BUDGET_MS - 40 }] }],
    ['ICACLS_FAILED', { whoami: [whoamiOk], save: [{ code: 5, stdout: '', stderr: '' }] }],
  ] as const)('holds on %s, its log naming the code and no path', async (code, answers) => {
    const { make, logs } = rig(structuredClone(answers) as unknown as Record<string, Answer[]>)
    await expect(make(FOLDER)).rejects.toEqual(new HandoffError('HANDOFF_UNAVAILABLE'))
    expect(logs).toEqual([`[handoff] private folder · ${code}`])
    expect(logs.join('\n')).not.toContain('src')
  })

  it.each([
    ['another account it did not name, an explicit entry left in place', `D:PAI(A;OICI;FA;;;${SID})(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FR;;;S-1-5-21-9-9-9-2002)`],
    ['Users', `D:PAI(A;OICI;FA;;;${SID})(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FR;;;BU)`],
    ['Everyone', `D:PAI(A;OICI;FA;;;${SID})(A;;FR;;;WD)`],
    ['Authenticated Users', `D:PAI(A;OICI;FA;;;${SID})(A;OICI;0x1200a9;;;AU)`],
    ['inheritance not removed', `D:AI(A;OICI;FA;;;${SID})(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)`],
    // A conditional entry, with parentheses of its own, before an open one: neither may hide the other.
    ['a conditional entry and Users after it', `D:PAI(XA;OICI;FA;;;WD;(Member_of {SID(BA)}))(A;OICI;FA;;;BU)(A;OICI;FA;;;${SID})`],
    ['an audit-free object entry of another kind', `D:PAI(A;OICI;FA;;;${SID})(ZA;OICI;FA;;;AU;(x))`],
  ])('holds when the folder read back still lets in %s', async (_case, sddl) => {
    const { make, logs } = rig({ whoami: [whoamiOk] }, { sddl })
    await expect(make(FOLDER)).rejects.toEqual(new HandoffError('HANDOFF_UNAVAILABLE'))
    expect(logs.at(-1)).toBe('[handoff] private folder · ACL_OPEN')
  })

  it('the built-in Administrator (RID 500), whom SDDL writes LA, is its own owner', async () => {
    const admin = 'S-1-5-21-1111111111-2222222222-3333333333-500'
    const { make, logs } = rig({ whoami: [{ code: 0, stdout: `"host\\Administrator","${admin}"\r\n`, stderr: '' }] },
      { sddl: 'D:PAI(A;OICI;FA;;;LA)(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)' })
    await make(FOLDER)
    expect(logs.at(-1)).toMatch(/· read back 30 ms$/)
    // Another account's LA is not the owner's.
    const other = rig({ whoami: [whoamiOk] }, { sddl: `D:PAI(A;OICI;FA;;;${SID})(A;OICI;FA;;;LA)` })
    await expect(other.make(FOLDER)).rejects.toBeInstanceOf(HandoffError)
    expect(other.logs.at(-1)).toBe('[handoff] private folder · ACL_OPEN')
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

  it('holds when what icacls saved is no access list, or nothing, and when the folder cannot be read', async () => {
    const notAnAcl = rig({ whoami: [whoamiOk] }, { sddl: 'O:BAG:SY' })
    await expect(notAnAcl.make(FOLDER)).rejects.toBeInstanceOf(HandoffError)
    expect(notAnAcl.logs.at(-1)).toBe('[handoff] private folder · ACL_UNREADABLE')
    // Every command answers 0, but the save wrote no file.
    const logs: string[] = []
    const nothing = privateFolders({ key: () => '1:42', runner: async () => whoamiOk, log: (line) => logs.push(line), now: () => 0 })
    await expect(nothing(FOLDER)).rejects.toBeInstanceOf(HandoffError)
    expect(logs.at(-1)).toBe('[handoff] private folder · ACL_UNREADABLE')
    const folderLogs: string[] = [], called: string[] = []
    const noFolder = privateFolders({ key: () => { throw new Error('ENOENT') }, runner: async (command) => { called.push(command); return ok },
      log: (line) => folderLogs.push(line), now: () => 0 })
    await expect(noFolder(FOLDER)).rejects.toEqual(new HandoffError('HANDOFF_UNAVAILABLE'))
    expect(called).toEqual([])
    expect(folderLogs).toEqual(['[handoff] private folder · FOLDER_UNREADABLE'])
  })

  it('a runner that throws is a failure like any other, held and logged', async () => {
    const logs: string[] = []
    const make = privateFolders({ key: () => '1:42', runner: async () => { throw new Error('spawn EACCES') }, log: (line) => logs.push(line),
      now: () => 0 })
    await expect(make(FOLDER)).rejects.toEqual(new HandoffError('HANDOFF_UNAVAILABLE'))
    expect(logs).toEqual(['[handoff] private folder · WHOAMI_FAILED'])
  })

  it('a failed owner read is not kept: the next one reads it again', async () => {
    const { make, ran } = rig({ whoami: [{ code: 1, stdout: '', stderr: '' }, whoamiOk] })
    await expect(make(FOLDER)).rejects.toBeInstanceOf(HandoffError)
    await make(FOLDER)
    expect(ran('whoami')).toHaveLength(2)
  })

  it('reads SDDL access lists by their allowed entries', () => {
    expect(sddlAllowed(PRIVATE_SDDL)).toEqual({ protectedDacl: true, trustees: [SID, 'SY', 'BA'] })
    // A deny entry names no one let in; an object entry does.
    expect(sddlAllowed('O:BAD:P(D;;FA;;;WD)(OA;;FA;;;BU)')).toEqual({ protectedDacl: true, trustees: ['BU'] })
    expect(sddlAllowed('O:BAG:SY')).toBeNull()
    // Every entry but a deny lets someone in, a conditional one too, and the parentheses inside one are its own.
    expect(sddlAllowed('D:P(XA;;FA;;;WD;(Member_of {SID(BA)}))(A;;FA;;;BU)(XD;;FA;;;AU;(x))'))
      .toEqual({ protectedDacl: true, trustees: ['WD', 'BU'] })
    // A SACL after the DACL is not read as its entries; one that does not close is no access list.
    expect(sddlAllowed('D:P(A;;FA;;;SY)S:(AU;SA;FA;;;WD)')).toEqual({ protectedDacl: true, trustees: ['SY'] })
    expect(sddlAllowed('D:P(A;;FA;;;SY')).toBeNull()
  })
})

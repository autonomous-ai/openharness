import { describe, expect, it } from 'vitest'
import type { GuestRunOptions, GuestRunResult } from '../guestRunner.js'
import { HandoffError } from '../handoffAuthority.js'
import { systemProgram } from './powershell.js'
import { PRIVATE_FOLDER_TIMEOUT_MS, privateFolders } from './privateFolder.js'

const SID = 'S-1-5-21-1111111111-2222222222-3333333333-1001'
const FOLDER = 'D:\\src\\repo\\.harness\\handoff'
type Call = { command: string; args: readonly string[]; options?: GuestRunOptions }
/** What a command answers, and after how long: by default whoami 40 ms, icacls 60 ms. */
type Answer = GuestRunResult & { ms?: number }

function rig(answers: Record<string, Answer[]>) {
  const calls: Call[] = [], logs: string[] = []
  let clock = 0
  const make = privateFolders({
    runner: async (command, args, options) => {
      calls.push({ command, args, options })
      const whoami = command.endsWith('whoami.exe'), queue = answers[whoami ? 'whoami' : 'icacls']!
      const { ms, ...answer } = queue.length > 1 ? queue.shift()! : queue[0]!
      clock += ms ?? (whoami ? 40 : 60)
      return answer
    },
    log: (line) => logs.push(line),
    now: () => clock,
  })
  return { make, calls, logs }
}
const whoamiOk: Answer = { code: 0, stdout: `"host\\person","${SID}"\r\n`, stderr: '' }
const ok: Answer = { code: 0, stdout: 'processed file', stderr: '' }

describe('privateFolders', () => {
  it('grants the folder to its owner by SID, SYSTEM and Administrators only, inheritance from above removed', async () => {
    const { make, calls, logs } = rig({ whoami: [whoamiOk], icacls: [ok] })
    await make(FOLDER)
    expect(calls).toEqual([
      { command: systemProgram('whoami.exe'), args: ['/user', '/fo', 'csv', '/nh'], options: { timeoutMs: PRIVATE_FOLDER_TIMEOUT_MS } },
      { command: systemProgram('icacls.exe'), args: [FOLDER, '/inheritance:r', '/grant:r', `*${SID}:(OI)(CI)F`, '*S-1-5-18:(OI)(CI)F',
        '*S-1-5-32-544:(OI)(CI)F'], options: { timeoutMs: PRIVATE_FOLDER_TIMEOUT_MS } },
    ])
    expect(logs).toEqual(['[handoff] private folder · whoami 40 ms · icacls 60 ms'])
  })

  it('reads the owner once a process', async () => {
    const { make, calls, logs } = rig({ whoami: [whoamiOk], icacls: [ok] })
    await make(FOLDER); await make(FOLDER)
    expect(calls.filter(({ command }) => command.endsWith('whoami.exe'))).toHaveLength(1)
    expect(logs.at(-1)).toBe('[handoff] private folder · whoami 0 ms · icacls 60 ms')
  })

  it.each([
    ['WHOAMI_FAILED', { whoami: [{ code: 1, stdout: '', stderr: 'denied' }], icacls: [ok] }],
    ['WHOAMI_FAILED', { whoami: [{ code: 0, stdout: 'not a csv line', stderr: '' }], icacls: [ok] }],
    ['WHOAMI_FAILED', { whoami: [{ code: null, stdout: '', stderr: 'spawn ENOENT' }], icacls: [ok] }],
    ['WHOAMI_TIMEOUT', { whoami: [{ code: null, stdout: '', stderr: '', ms: PRIVATE_FOLDER_TIMEOUT_MS }], icacls: [ok] }],
    ['ICACLS_FAILED', { whoami: [whoamiOk], icacls: [{ code: 5, stdout: '', stderr: `${FOLDER}: Access is denied.` }] }],
    ['ICACLS_FAILED', { whoami: [whoamiOk], icacls: [{ code: null, stdout: '', stderr: 'spawn ENOENT' }] }],
    ['ICACLS_TIMEOUT', { whoami: [whoamiOk], icacls: [{ code: null, stdout: '', stderr: '', ms: PRIVATE_FOLDER_TIMEOUT_MS }] }],
  ] as const)('holds on %s, its log naming the code and no path', async (code, answers) => {
    const { make, logs } = rig(structuredClone(answers) as unknown as Record<string, Answer[]>)
    await expect(make(FOLDER)).rejects.toEqual(new HandoffError('HANDOFF_UNAVAILABLE'))
    expect(logs).toEqual([`[handoff] private folder · ${code}`])
    expect(logs.join('\n')).not.toContain('src')
  })

  it('a runner that throws is a failure like any other, held and logged', async () => {
    const logs: string[] = []
    const make = privateFolders({ runner: async () => { throw new Error('spawn EACCES') }, log: (line) => logs.push(line), now: () => 0 })
    await expect(make(FOLDER)).rejects.toEqual(new HandoffError('HANDOFF_UNAVAILABLE'))
    expect(logs).toEqual(['[handoff] private folder · WHOAMI_FAILED'])
  })

  it('a failed owner read is not kept: the next one reads it again', async () => {
    const { make, calls } = rig({ whoami: [{ code: 1, stdout: '', stderr: '' }, whoamiOk], icacls: [ok] })
    await expect(make(FOLDER)).rejects.toBeInstanceOf(HandoffError)
    await make(FOLDER)
    expect(calls.filter(({ command }) => command.endsWith('whoami.exe'))).toHaveLength(2)
  })
})

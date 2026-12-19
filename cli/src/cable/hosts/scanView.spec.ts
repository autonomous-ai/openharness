// What one look of the open scan asks this computer (scanView.ts): one process list for every question it can answer.
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentCommandOwnershipSnapshot } from '../../lib/engineBin.js'
import { externalReadFailed } from '../../lib/sessionSearch/evidence.js'
import type { ProcessView, RunningProcess } from '../../lib/sessionSearch/externals/types.js'
import { codexStarted, FILES_LOOKS, scanViews } from './scanView.js'

const row = (over: Partial<RunningProcess>): RunningProcess => ({ pid: 1, ppid: 0, executable: 'zsh', args: 'zsh', ...over })

const ownership = async () => ({}) as AgentCommandOwnershipSnapshot
function rig(lists: RunningProcess[][], platform: NodeJS.Platform = 'darwin') {
  const asked: string[] = []
  const conversations = { started: 'none' }
  const told: Array<Promise<readonly RunningProcess[]>> = []
  const view = (): ProcessView => {
    const list = Promise.resolve(lists.shift() ?? [])
    return {
      list: () => list, alive: () => true, openFiles: async () => new Map(), cwds: async () => new Map(),
      openFilesOf: async (commands) => { asked.push(`files ${commands}`); return new Map([[7, ['/r']]]) },
    }
  }
  const scan = scanViews({ view, ttys: async (pids) => { asked.push(`ttys ${pids}`); return new Map(pids.map((pid) => [pid, `/dev/asked${pid}`])) },
    started: async () => conversations.started, ownership, platform },
    (list) => told.push(list))
  return { ...scan, asked, told, conversations }
}

describe('a look of the open scan', () => {
  it('tells the process list it read', async () => {
    const r = rig([[row({ pid: 5 })]])
    const list = r.view().list()
    expect(r.told).toEqual([list])
    expect(await list).toEqual([row({ pid: 5 })])
  })

  it('asks for the open files of an engine only while a process names it', async () => {
    const r = rig([[row({ pid: 5 })], [row({ pid: 7, executable: 'Codex' })], [row({ pid: 8, args: 'node /opt/codex/cli.js' })], [row({ pid: 9, commandPath: '/Apps/Codex.app/x' })]])
    expect(await r.view().openFilesOf(['codex', 'Codex'])).toEqual(new Map())
    expect(r.asked).toEqual([])
    for (let i = 0; i < 3; i++) expect(await r.view().openFilesOf(['codex', 'Codex'])).toEqual(new Map([[7, ['/r']]]))
    expect(r.asked).toHaveLength(3)
  })

  it('asks again for the open files as a process or a conversation starts, and every fifth look', async () => {
    const codex = (pid: number, generation: string) => [row({ pid, executable: 'codex', generation })]
    const r = rig([...Array.from({ length: FILES_LOOKS + 2 }, () => codex(7, 'a')), codex(7, 'b'), codex(7, 'b')])
    const look = async () => { expect(await r.view().openFilesOf(['codex'])).toEqual(new Map([[7, ['/r']]])); return r.asked.length }
    for (let n = 0; n < FILES_LOOKS; n++) expect(await look()).toBe(1)
    expect([await look(), await look()]).toEqual([2, 2])
    // Another process by that pid.
    expect(await look()).toBe(3)
    r.conversations.started = 'one'
    expect(await look()).toBe(4)
  })

  it('asks on Windows as a process whose image is the engine\'s starts, no other that names it', async () => {
    const codex = row({ pid: 7, executable: 'C:\\bin\\Codex.EXE', generation: 'a' })
    const other = (pid: number) => row({ pid, executable: 'C:\\bin\\node.exe', args: 'node test codex', generation: 'a' })
    const r = rig([[other(8)], [codex, other(8)], [codex, other(9)], [{ ...codex, generation: 'b' }, other(9)]], 'win32')
    const asked: number[] = []
    for (let n = 0; n < 4; n++) { await r.view().openFilesOf(['codex', 'Codex']); asked.push(r.asked.length) }
    expect(asked).toEqual([0, 1, 1, 2])
  })

  it('asks again at the next look after a read that failed, with what it did give', async () => {
    let reads = 0
    const list = async () => [row({ pid: 7, executable: 'codex' })]
    const { view } = scanViews({
      view: () => ({ list, openFilesOf: async () => { if (++reads === 1) externalReadFailed(new Error('late'), 'process files'); return new Map([[7, ['/r']]]) } }) as unknown as ProcessView,
      ttys: async () => new Map(), started: async () => '', ownership, platform: 'darwin',
    }, () => {})
    for (const expected of [1, 2, 2]) {
      expect(await view().openFilesOf(['codex'])).toEqual(new Map([[7, ['/r']]]))
      expect(reads).toBe(expected)
    }
  })

  it('takes no word of an engine from another account\'s process, whose files it could not list', async () => {
    const r = rig([[row({ pid: 5 }), row({ pid: 7, executable: 'codex', args: 'codex', other: true })]])
    expect(await r.view().openFilesOf(['codex'])).toEqual(new Map())
    expect(r.asked).toEqual([])
  })

  it('asks for the open files when the list could not be read', async () => {
    const r = rig([[]])
    expect(await r.view().openFilesOf(['codex'])).toEqual(new Map([[7, ['/r']]]))
  })

  it('takes each terminal from the list, and asks only for those the list does not say', async () => {
    const r = rig([[row({ pid: 5, tty: 'ttys004' }), row({ pid: 6, tty: null }), row({ pid: 7 })]])
    void r.view().list()
    expect(await r.ttys([5, 6])).toEqual(new Map([[5, '/dev/ttys004'], [6, null]]))
    expect(r.asked).toEqual([])
    expect(await r.ttys([5, 7, 8])).toEqual(new Map([[5, '/dev/ttys004'], [7, '/dev/asked7'], [8, '/dev/asked8']]))
    expect(r.asked).toEqual(['ttys 7,8'])
  })

  it('reads each engine\'s files as it is given', () => {
    expect(rig([]).view().ownership).toBe(ownership)
  })

  it('asks for every terminal before a list was read, and when its read failed', async () => {
    const r = rig([])
    expect(await r.ttys([5])).toEqual(new Map([[5, '/dev/asked5']]))
    const failing = scanViews({ view: () => ({ list: () => Promise.reject(new Error('no ps')) }) as unknown as ProcessView, ttys: async () => new Map([[5, null]]), started: async () => '', ownership, platform: 'darwin' }, () => {})
    await failing.view().list().catch(() => {})
    expect(await failing.ttys([5])).toEqual(new Map([[5, null]]))
  })
})

describe('codexStarted', () => {
  let home = ''
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 0, 5, 12) })
    home = mkdtempSync(join(tmpdir(), 'codex-started-'))
  })
  afterEach(() => {
    vi.useRealTimers()
    rmSync(home, { recursive: true, force: true })
  })

  it('changes as a conversation starts in any home, the day\'s first too, and with the day; not as one goes on', async () => {
    const homes = [join(home, 'one'), join(home, 'two')]
    const started = codexStarted({ roots: () => homes })
    const day = join(homes[1], 'sessions', '2026', '01', '05')
    const seen = [await started()]
    const next = async () => { seen.push(await started()); return seen.at(-1) !== seen.at(-2) }
    expect(await next()).toBe(false)
    mkdirSync(day, { recursive: true })
    writeFileSync(join(day, 'rollout-a.jsonl'), 'a')
    // A folder's stamp is the file system's own clock: set, so no two changes share one.
    utimesSync(day, 1_000, 1_000)
    expect(await next()).toBe(true)
    writeFileSync(join(day, 'rollout-a.jsonl'), 'more')
    expect(await next()).toBe(false)
    writeFileSync(join(day, 'rollout-b.jsonl'), 'b')
    expect(await next()).toBe(true)
    vi.setSystemTime(new Date(2026, 0, 6, 0, 1))
    expect(await next()).toBe(true)
  })
})

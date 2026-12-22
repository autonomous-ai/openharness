import { spawn, type ChildProcess } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentView } from '../core/api.js'
import type { ProcessView, RunningProcess } from '../lib/sessionSearch/externals/types.js'
import { answers, silentDisk } from '../testing/silentDisk.js'
import { isHeldElsewhere, lookNow } from './holders.js'

vi.mock('node:fs/promises', async (real) => (await import('../testing/silentDisk.js')).withSilentDisk(await real()))

const ID = '11111111-1111-4111-8111-111111111111', OTHER = '22222222-2222-4222-8222-222222222222'
const STARTED = Date.UTC(2026, 11, 19, 12)
let root: string, a: string, b: string
/** Those that run, and the files each has open. */
let processes: RunningProcess[], open: Map<number, string[]>

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'holders-')))
  ;[a, b] = ['a', 'b'].map((name) => join(root, name))
  for (const home of [a, b]) mkdirSync(join(home, 'sessions'), { recursive: true })
  processes = []
  open = new Map()
})
afterEach(() => { rmSync(root, { recursive: true, force: true }) })

const view = (): ProcessView => ({
  list: async () => processes, openFiles: async () => open, openFilesOf: async () => open, cwds: async () => new Map(),
  alive: (pid) => processes.some((row) => row.pid === pid),
})
const runs = (pid: number, name: string, ppid = 1): void => { processes.push({ pid, ppid, executable: name, args: name, started: STARTED }) }
/** Claude Code's record of its own process. */
function claude(pid: number, home: string, sessionId = ID, startedAt = STARTED): void {
  runs(pid, 'claude')
  writeFileSync(join(home, 'sessions', `${pid}.json`), JSON.stringify({ pid, sessionId, startedAt, status: 'idle' }))
}
function codex(pid: number, home: string, sessionId = ID, ppid = 1): void {
  runs(pid, 'codex', ppid)
  open.set(pid, [join(home, 'sessions', '2026', '12', '19', `rollout-2026-12-19T12-00-00-${sessionId}.jsonl`)])
}
const held = (engine: 'claude' | 'codex', pid: number | null = 10): Promise<boolean | null> => isHeldElsewhere(
  { engine, sessionId: ID, processIdentity: pid === null ? null : { pid } as AgentView['processIdentity'] }, [a, b], view())

describe.each([['claude', claude], ['codex', codex]] as const)('%s: who has a conversation open', (engine, starts) => {
  it('the agent\'s own engine alone', async () => {
    starts(10, a)
    starts(11, a, OTHER)
    expect(await held(engine)).toBe(false)
  })

  it.each([['the same account', () => a], ['the other one', () => b]])('another engine too, on %s', async (_, home) => {
    starts(10, a)
    starts(11, home())
    expect(await held(engine)).toBe(true)
  })

  it('another one, and the agent\'s own not seen', async () => {
    runs(10, engine)
    starts(11, a)
    expect(await held(engine)).toBe(true)
  })

  it('nobody seen, or one and it isn\'t known which the agent\'s is: it can\'t be told', async () => {
    runs(10, engine)
    expect(await held(engine)).toBeNull()
    starts(11, a)
    expect(await held(engine, null)).toBeNull()
    starts(12, a)
    expect(await held(engine, null)).toBe(true)
  })
})

it('claude: the record of a process that ended, or whose number another has since, is nobody\'s', async () => {
  claude(10, a)
  claude(11, a)
  processes = processes.filter(({ pid }) => pid !== 11)
  expect(await held('claude')).toBe(false)
  claude(12, a, ID, STARTED - 60_000)
  expect(await held('claude')).toBe(false)
})

it('codex: the agent\'s launcher and the engine it started are one', async () => {
  runs(10, 'codex')
  codex(11, a, ID, 10)
  expect(await held('codex')).toBe(false)
  expect(await held('codex', 11)).toBe(false)
})

it('codex: one that the app\'s server holds is no pane\'s', async () => {
  codex(10, a)
  codex(11, a)
  processes[1].args = 'codex app-server'
  expect(await held('codex')).toBe(false)
})

it.skipIf(process.platform === 'win32')('codex: one that an interpreter runs is asked too, and nothing that isn\'t Codex', async () => {
  runs(10, 'codex')
  processes.push({ pid: 11, ppid: 1, executable: 'node', args: 'node /usr/local/bin/codex', started: STARTED })
  runs(12, 'codex-audit')
  const asked: (readonly number[])[] = []
  await lookNow('codex', { ...view(), openFiles: async (pids) => { asked.push(pids); return open } }).openFilesOf(['codex'])
  expect(asked).toEqual([[10, 11]])
})

/** A process of its own that holds [path] as Codex holds a writer lock (codex-rs/rollout/src/writer_lock.rs), as the app's server
 *  under an editor does while it has the thread open. Its pid, once it holds it. */
async function holdsLock(path: string): Promise<number> {
  const child = spawn(process.execPath, ['-e', `require('node:fs').openSync(${JSON.stringify(path)}, 2 | 0x20); console.log('held'); setInterval(() => {}, 60_000)`],
    { stdio: ['ignore', 'pipe', 'inherit'] })
  children.push(child)
  await new Promise<void>((resolve, reject) => {
    child.stdout!.on('data', () => { resolve() })
    child.on('exit', (code) => { reject(new Error(`exited ${code}`)) })
  })
  return child.pid!
}
const children: ChildProcess[] = []
afterEach(() => { for (const child of children.splice(0)) child.kill() })

describe('codex: the writer lock of its conversation (#5900)', () => {
  const lockIn = (home: string): string => {
    mkdirSync(join(home, 'thread-writer-locks'), { recursive: true })
    const path = join(home, 'thread-writer-locks', `${ID}.lock`)
    writeFileSync(path, '')
    return path
  }

  it.runIf(process.platform === 'darwin')('held by a process that is not the agent\'s own engine: it is open elsewhere', async () => {
    codex(10, a)
    const holder = await holdsLock(lockIn(b))
    expect(await held('codex')).toBe(true)
    // The agent's own engine, or one under it, holds its own lock.
    runs(holder, 'codex', 10)
    expect(await held('codex')).toBe(false)
  })

  it('on Linux, by /proc/locks: by the file each lock is on, and who holds it', async () => {
    codex(10, a)
    const { ino } = statSync(lockIn(a), { bigint: true })
    const locks = (pid: number) => `1: FLOCK  ADVISORY  WRITE ${pid} 08:01:${ino} 0 EOF\n2: POSIX  ADVISORY  READ 77 fd:00:12 0 EOF\n`
    const asked = (pid: number) => isHeldElsewhere({ engine: 'codex', sessionId: ID, processIdentity: { pid: 10 } as AgentView['processIdentity'] }, [a, b],
      view(), { platform: 'linux', procLocks: async () => locks(pid) })
    expect(await asked(4242)).toBe(true)
    expect(await asked(10)).toBe(false)
  })

  it('on Windows nobody can name a holder: only the panes say', async () => {
    codex(10, a)
    lockIn(a)
    expect(await isHeldElsewhere({ engine: 'codex', sessionId: ID, processIdentity: { pid: 10 } as AgentView['processIdentity'] }, [a, b],
      view(), { platform: 'win32', lsof: async () => { throw new Error('not asked') } })).toBe(false)
  })

  // Each home is asked as every folder of the accounts is (answered.ts): a stat of one on a volume that doesn't answer held the
  // switch's look, and lsof would wait on it too (#5982's review). A holder seen in the other is enough; none seen is no answer,
  // which the switch takes for busy.
  it('a home that does not answer: lsof is asked of the other alone, and with no holder seen there, no answer', { timeout: 15_000 }, async () => {
    codex(10, a)
    const there = lockIn(a)
    lockIn(b)
    silentDisk.path = b
    const asked: string[][] = []
    const look = (holders: number[]) => isHeldElsewhere({ engine: 'codex', sessionId: ID, processIdentity: { pid: 10 } as AgentView['processIdentity'] },
      [a, b], view(), { platform: 'darwin', lsof: async (paths) => { asked.push([...paths]); return holders } })
    try {
      await expect(look([])).rejects.toMatchObject({ code: 'ETIMEDOUT' })
      expect(await look([4242])).toBe(true)
      expect(asked).toEqual([[there], [there]])
    } finally { await answers() }
  })

  it('no lock there, or Claude Code: nothing more is asked', async () => {
    codex(10, a)
    expect(await isHeldElsewhere({ engine: 'codex', sessionId: ID, processIdentity: { pid: 10 } as AgentView['processIdentity'] }, [a, b],
      view(), { lsof: async () => { throw new Error('not asked') } })).toBe(false)
  })
})

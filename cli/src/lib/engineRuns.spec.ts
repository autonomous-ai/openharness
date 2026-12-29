/**
 * The record of the engines' commands that run. Real files in a throwaway folder; a clock and a process table of the
 * test's own, unless a case says real; real Node processes where the claim is about two. No engine is run: a command is
 * a number in that table, or a script in the test's folder.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { recordRunning } from '../testing/engineRunRecord.js'
import { fakePid } from '../testing/fakePid.js'
import { engineRuns, outputFolder, type EngineRunAsk, type EngineRuns, type EngineRunsDeps, type RunningCommand } from './engineRuns.js'
import { processStartMarker } from './processLiveness.js'
import { setProcessTableSource, type ProcessRow } from './processTable.js'

const disk = vi.hoisted(() => ({
  before: null as ((call: 'open' | 'cut', path: string) => void) | null,
  removing: null as ((path: string) => Promise<void>) | null,
}))
vi.mock('node:fs', async (original) => {
  const actual = await original<typeof import('node:fs')>()
  return { ...actual,
    openSync: (...args: Parameters<typeof actual.openSync>) => { disk.before?.('open', String(args[0])); return actual.openSync(...args) },
    // What is cut is an open file: its path here is the file's number.
    ftruncateSync: (...args: Parameters<typeof actual.ftruncateSync>) => { disk.before?.('cut', String(args[0])); return actual.ftruncateSync(...args) },
  }
})
// The record's own write opens its temporary file so, and output is removed so.
vi.mock('node:fs/promises', async (original) => {
  const actual = await original<typeof import('node:fs/promises')>()
  return { ...actual,
    open: async (...args: Parameters<typeof actual.open>) => { disk.before?.('open', String(args[0])); return actual.open(...args) },
    rm: async (...args: Parameters<typeof actual.rm>) => { await disk.removing?.(String(args[0])); return actual.rm(...args) },
  }
})
/** The pid [asPid] gives this worker: a small one is a process of this machine's, whose start no case may read. */
const pretended = vi.hoisted(() => ({ pid: null as number | null }))
vi.mock('./processLiveness.js', async (original) => {
  const actual = await original<typeof import('./processLiveness.js')>()
  // Its start is none, as `ps` says of a pid that is not there: in the record, and in the lock's line.
  return { ...actual,
    processStartMarker: (pid: number) => pid === pretended.pid ? null : actual.processStartMarker(pid),
    processLockIdentity: (pid: number) =>
      pid === pretended.pid ? { startMarker: '', generationMarker: '' } : actual.processLockIdentity(pid),
  }
})

const onWindows = process.platform === 'win32'
const asRoot = process.getuid?.() === 0
const SOURCE = new URL('./engineRuns.ts', import.meta.url).href
const LOADER = new URL('../../node_modules/tsx/dist/loader.mjs', import.meta.url).href
const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
const MIB = 1024 * 1024
/** A process that is not there. Each pid of the test's is one no system gives, else it can be this worker's own. */
const GONE = fakePid(3)

let dir = ''
let dataDir = ''
let file = ''
let lock = ''
let clock = 0
let slept: number[] = []
/** What happens while a wait goes on. */
let tick: (() => void) | null = null
let live = new Set<number>()
let nextPid = 0
let lines: string[] = []
const children: Array<{ child: ChildProcess; ended: Promise<number | null> }> = []
const at = (name: string): string => join(dir, name)
const soon = <T>(check: () => T): Promise<T> => vi.waitFor(check, { timeout: 20_000, interval: 5 })

/** This boot, as the test has it: its id, and for how many seconds it has run. */
const BOOT = 'linux:the-tests-boot'
let boot: string | null = BOOT
let up: number | null = 5_000

const deps: EngineRunsDeps = {
  now: () => clock,
  sleep: async (ms) => { slept.push(ms); clock += ms; tick?.() },
  runs: async (pid) => live.has(pid),
  exists: (pid) => live.has(pid),
  stat: () => { throw new Error('not asked') },
  boot: () => boot,
  uptime: () => up,
}
/** A Harness process's record: each is one of its own, on the same folder. */
const harness = (): EngineRuns => engineRuns(dataDir, (line) => { lines.push(line) }, deps)
/** The same with the real process table, at the test's time. */
const realTable = (more: Partial<EngineRunsDeps> = {}): EngineRuns =>
  engineRuns(dataDir, (line) => { lines.push(line) }, { now: deps.now, sleep: deps.sleep, ...more })
/** A command that runs until the test says it ended. */
const command = (pid = fakePid(nextPid++)): { pid: number } => { live.add(pid); return { pid } }
const folder = (name: string): string => { mkdirSync(at(name), { recursive: true }); return at(name) }
const ask = (more: Partial<EngineRunAsk> = {}): EngineRunAsk => ({ engine: 'codex', words: 'plugin add', timeMs: MINUTE, waitMs: 0, ...more })
type Begun = { id: string; began: number; run: { pid: number } }
async function started(more: Partial<EngineRunAsk> = {}, pid?: number): Promise<Begun> {
  const made = await harness().start(ask(more), () => command(pid))
  if (!('id' in made)) throw new Error(`not started: ${JSON.stringify(made)}`)
  return made
}
type Row = Record<string, unknown>
const record = (): Row[] => JSON.parse(readFileSync(file, 'utf8')) as Row[]
const write = (rows: Row[]): void => writeFileSync(file, JSON.stringify(rows))
/** An entry as another process wrote it. */
const entry = (more: Row = {}): Row => ({
  id: randomUUID(), kind: 'command', engine: 'codex', words: 'plugin list', pid: fakePid(4242), start: '', by: process.pid, byStart: '',
  began: clock, until: clock + MINUTE, ...more,
})
/** That command, as an answer names it. */
const named = (row: Row, left: boolean): RunningCommand =>
  ({ engine: row.engine, words: row.words, pid: row.pid, began: row.began, left }) as RunningCommand
const starterGone = (): void => { live.delete(process.pid) }
const refused = (code: string): Error => Object.assign(new Error(code), { code })
/** Whether it is a write of the record that opens [path]. */
const isSave = (path: string): boolean => path.startsWith(`${file}.`) && path.endsWith('.tmp')
/** The record's writes from the [from]th on find no room. */
function noRoom(from = 1): void {
  let writes = 0
  disk.before = (call, path) => {
    if (call === 'open' && isSave(path) && ++writes >= from) throw refused('ENOSPC')
  }
}
/** Each file that is opened, or cut, from now on. */
function opens(): string[] {
  const paths: string[] = []
  disk.before = (_, path) => { paths.push(path) }
  return paths
}
/** [act], done once just before the lock is next made. */
function beforeTheLock(act: () => void): void {
  disk.before = (call, path) => {
    if (call !== 'open' || path !== lock) return
    disk.before = null
    act()
  }
}
/** An output file of [id]'s, of so many bytes and none on the disk. */
function output(id: string, name: string, bytes: number): string {
  mkdirSync(outputFolder(dataDir, id), { recursive: true, mode: 0o700 })
  const path = join(outputFolder(dataDir, id), name)
  writeFileSync(path, '')
  truncateSync(path, bytes)
  return path
}
async function asPlatform<T>(value: NodeJS.Platform, act: () => Promise<T> | T): Promise<T> {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  Object.defineProperty(process, 'platform', { ...platform, value })
  try { return await act() } finally { Object.defineProperty(process, 'platform', platform) }
}
const asWindows = <T>(act: () => Promise<T> | T): Promise<T> => asPlatform('win32', act)
async function asPid<T>(value: number, act: () => Promise<T> | T): Promise<T> {
  const pid = Object.getOwnPropertyDescriptor(process, 'pid')!
  Object.defineProperty(process, 'pid', { ...pid, value })
  pretended.pid = value
  try { return await act() } finally {
    Object.defineProperty(process, 'pid', pid)
    pretended.pid = null
  }
}
/** An exact start, as Windows' process table says one: [ms] after the test's time. */
const startAt = (ms: number): string => `w:${BigInt(clock + ms + 11_644_473_600_000) * 10_000n}`
/** A row of that table, of a process that started then. */
const row = (ms: number, pid = process.pid): ProcessRow => ({ pid, parentPid: 1, executable: 'node', startMarker: startAt(ms), args: '' })
const EXACT = expect.stringMatching(/^w:\d+$/) as unknown
/** That table's rows of the process [startedAsWindows] starts and of this one. */
const exactStarts = (): ProcessRow[] => [row(7, process.ppid), row(-MINUTE)]
/** A command started as Windows, its exact start not known before [say] says the table: each other read of it is refused. */
async function startedAsWindows(): Promise<{ id: string; say(rows: ProcessRow[] | null): void }> {
  let say!: (rows: ProcessRow[] | null) => void
  setProcessTableSource(() => new Promise((done) => { say = done }))
  const made = await asWindows(() => realTable().start(ask(), () => ({ pid: process.ppid })))
  setProcessTableSource(async () => null)
  return { id: (made as Begun).id, say }
}
/** A record that cannot be read is said, and read again after a wait that blocks: neither is the test's. */
const quiet = (): void => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(Atomics, 'wait').mockReturnValue('timed-out')
}

beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'engine-runs-')))
  dataDir = folder('data')
  chmodSync(dataDir, 0o700)
  file = join(dataDir, 'engine-runs.json')
  lock = join(dataDir, 'engine-runs.lock')
  clock = Date.UTC(2026, 10, 30)
  boot = BOOT
  up = 5_000
  slept = []
  tick = null
  live = new Set([process.pid])
  nextPid = 1000
  lines = []
  // On Windows each start reads the process table, and saves what it says once it is there: the system's own would change
  // the record as a case looks at it.
  setProcessTableSource(async () => null)
})
afterEach(async () => {
  disk.before = null
  disk.removing = null
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  setProcessTableSource(null)
  for (const { child, ended } of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await ended
  }
  if (existsSync(dataDir)) chmodSync(dataDir, 0o700)
  rmSync(dir, { recursive: true, force: true })
})

/** A Harness process of the test's own, real in all it does: [runs] is its record, and it runs [body] once `go` is. One
 *  nothing lets go ends by itself. */
function harnessProcess(name: string, body: string): { child: ChildProcess; ended: Promise<number | null> } {
  const script = `
    import { spawn } from 'node:child_process'
    import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
    import { join } from 'node:path'
    const [name, dir, dataDir] = ${JSON.stringify([name, dir, dataDir])}
    const at = (file) => join(dir, file)
    const giveUp = Date.now() + 60000
    const { engineRuns } = await import(${JSON.stringify(SOURCE)})
    const runs = engineRuns(dataDir)
    const ask = { engine: 'codex', words: 'plugin add', timeMs: 60000, waitMs: 60000 }
    writeFileSync(at('ready-' + name), '')
    while (!existsSync(at('go'))) { if (Date.now() > giveUp) process.exit(9); await new Promise((done) => setTimeout(done, 5)) }
    ${body}
  `
  const child = spawn(process.execPath, ['--import', LOADER, '--input-type=module', '-e', script], { stdio: ['ignore', 'ignore', 'inherit'], windowsHide: true })
  const ended = new Promise<number | null>((resolve, reject) => { child.once('error', reject).once('close', resolve) })
  children.push({ child, ended })
  return { child, ended }
}

describe('one command an engine', () => {
  it('two processes, one engine, two homes\' worth of calls, never two at once (real)', async () => {
    writeFileSync(at('fake.cjs'), `
      const { appendFileSync } = require('node:fs')
      const say = (text) => appendFileSync(${JSON.stringify(at('log'))}, text + ' ' + process.argv[2] + '\\n')
      say('in')
      setTimeout(() => say('out'), 50)
    `)
    const five = `
    const home = at('home-' + name)
    mkdirSync(home)
    for (let i = 0; i < 5; i++) {
      let ended
      const made = await runs.start(ask, () => {
        const child = spawn(process.execPath, [at('fake.cjs'), name], { stdio: 'ignore', windowsHide: true, env: { ...process.env, CODEX_HOME: home } })
        ended = new Promise((done) => child.once('exit', done))
        return { pid: child.pid ?? null }
      })
      if (!('id' in made)) throw new Error(JSON.stringify(made))
      await ended
      await runs.ended(made.id)
    }`
    const both = [harnessProcess('a', five), harnessProcess('b', five)]
    await soon(() => expect([existsSync(at('ready-a')), existsSync(at('ready-b'))]).toEqual([true, true]))
    writeFileSync(at('go'), '')
    expect(await Promise.all(both.map(({ ended }) => ended))).toEqual([0, 0])
    const log = readFileSync(at('log'), 'utf8').split('\n').filter(Boolean)
    expect(log).toHaveLength(20)
    expect(log.filter((text, i) => i % 2 === 0 ? !text.startsWith('in ') : text !== log[i - 1]!.replace('in ', 'out '))).toEqual([])
    expect(record()).toEqual([])
    expect(readdirSync(dataDir)).toEqual(['engine-runs.json'])
  })

  it('the other engine runs beside it', async () => {
    await started()
    await started({ engine: 'claude', waitMs: 15_000 })
    expect(await harness().hold('claude', 0)).toMatchObject({ busy: { engine: 'claude' } })
    expect((await harness().running()).map(({ engine }) => engine)).toEqual(['codex', 'claude'])
    expect(slept).toEqual([])
  })

  it('another took the turn between the look and the lock: nothing is started beside it', async () => {
    const other = entry()
    const meanwhile = (): void => beforeTheLock(() => { write([other]); live.add(fakePid(4242)) })
    const start = vi.fn(() => command())
    meanwhile()
    expect(await harness().start(ask(), start)).toEqual({ busy: named(other, false) })
    expect(start).not.toHaveBeenCalled()
    // One that may wait does, for that one too.
    rmSync(file)
    meanwhile()
    tick = () => { live.delete(fakePid(4242)) }
    expect(await harness().start(ask({ waitMs: 15_000 }), start)).toMatchObject({ id: expect.any(String) })
    expect(slept).toEqual([250])
  })

  it('one left is seen by a restarted daemon: it runs, it is busy, nothing of that engine starts, and the other\'s does', async () => {
    const { began, run } = await started()
    clock += MINUTE
    starterGone()
    const busy = { engine: 'codex', words: 'plugin add', pid: run.pid, began, left: true }
    const restarted = harness()
    const start = vi.fn(() => command())
    for (const ms of [0, 3 * DAY]) {
      clock += ms
      expect(await restarted.running()).toEqual([busy])
      expect(await restarted.hold('codex', 15_000)).toEqual({ busy })
      expect(await restarted.start(ask({ waitMs: 15_000 }), start)).toEqual({ busy })
    }
    expect(start).not.toHaveBeenCalled()
    expect(slept).toEqual([])
    await started({ engine: 'claude' })
    // It ended, by itself: the turn is free.
    live.delete(run.pid)
    expect(await restarted.start(ask(), start)).toMatchObject({ id: expect.any(String) })
  })

  it('an entry this version does not know stays, and neither blocks, counts nor shows', async () => {
    const unknown = [
      entry({ kind: 'signIn', until: clock - 1, more: { of: 'its own' } }), entry({ engine: 'another', until: clock - 1 }), entry({ id: 'x' }),
    ]
    write(unknown)
    live.add(fakePid(4242))
    const { id } = await started()
    expect(await harness().running()).toMatchObject([{ pid: fakePid(1000) }])
    expect(await harness().look()).toBe(0)
    live.delete(fakePid(4242))
    await harness().look()
    expect(record().slice(0, 3)).toEqual(unknown)
    await harness().ended(id)
    expect(record()).toEqual(unknown)
  })

  it.each<[string, Row]>([
    ['pid is no number', { pid: String(fakePid(4242)) }], ['pid is no pid', { pid: 0 }], ['pid is not whole', { pid: 1.5 }], ['pid is not there', { pid: undefined }],
    ['start is no text', { start: 7 }], ['start is not there', { start: undefined }], ['starter is no number', { by: '1' }], ['starter is null', { by: null }],
    ['starter\'s start is no text', { byStart: null }], ['beginning is no number', { began: '2026' }], ['end is no number', { until: null }],
    ['words are none', { words: ['plugin', 'list'] }], ['boot is no text', { boot: 7 }], ['uptime is no number', { uptime: 'long' }],
  ])('so does one whose %s', async (_, more) => {
    write([entry({ until: clock - 1, ...more })])
    const kept = record()
    for (const runs of [true, false]) {
      if (runs) live.add(fakePid(4242))
      else live.delete(fakePid(4242))
      expect(await harness().running()).toEqual([])
      expect(await harness().look()).toBe(0)
      const { id } = await started()
      await harness().ended(id)
      expect(record()).toEqual(kept)
    }
  })

  it('an entry whose id is none of the record\'s own names no folder to remove', async () => {
    const outside = folder('precious')
    write([entry({ id: '/../../precious' })])
    await harness().look()
    await started()
    expect(existsSync(outside)).toBe(true)
  })
})

describe('a wait for a turn', () => {
  it('lasts up to 15 s for one in time, then says it is busy, with its words', async () => {
    const { began, run } = await started({ words: 'plugin marketplace add' })
    const start = vi.fn(() => command())
    expect(await harness().start(ask({ waitMs: 15_000 }), start)).toEqual({
      busy: { engine: 'codex', words: 'plugin marketplace add', pid: run.pid, began, left: false },
    })
    expect(start).not.toHaveBeenCalled()
    expect(slept).toEqual(Array(60).fill(250))
  })

  it('ends as soon as that one has', async () => {
    const { run } = await started()
    tick = () => { if (slept.length === 3) live.delete(run.pid) }
    expect(await harness().start(ask({ waitMs: 15_000 }), () => command(fakePid(77)))).toMatchObject({ run: { pid: fakePid(77) } })
    expect(slept).toEqual([250, 250, 250])
    expect(record()).toMatchObject([{ pid: fakePid(77) }])
  })

  it('of 0 never sleeps', async () => {
    await started()
    expect(await harness().start(ask(), () => command())).toHaveProperty('busy')
    expect(await harness().hold('codex', 0)).toHaveProperty('busy')
    expect(slept).toEqual([])
  })

  it.each([['60 s', MINUTE], ['3 days', 3 * DAY]])('is none for one past its time (%s)', async (_, ms) => {
    const { began, run } = await started()
    clock += ms
    expect(await harness().start(ask({ waitMs: 15_000 }), () => command())).toEqual({
      busy: { engine: 'codex', words: 'plugin add', pid: run.pid, began, left: true },
    })
    expect(slept).toEqual([])
  })

  it('is over once the one waited for is past its time', async () => {
    await started({ timeMs: 1_000 })
    expect(await harness().start(ask({ waitMs: 15_000 }), () => command())).toHaveProperty('busy.left', true)
    expect(slept).toEqual(Array(4).fill(250))
  })

  it('goes on for one whose starter is gone and whose time is not up', async () => {
    const { run } = await started()
    starterGone()
    expect(await harness().hold('codex', 0)).toHaveProperty('busy.left', true)
    tick = () => { if (slept.length === 2) live.delete(run.pid) }
    expect(await harness().start(ask({ waitMs: 15_000 }), () => command(fakePid(77)))).toMatchObject({ run: { pid: fakePid(77) } })
    expect(slept).toEqual([250, 250])
  })

  it('tells its commands from a starter whose pid is a small number, as on Windows', async () => {
    // The Windows arm64 runner's worker had pid 1000: no command of the test's may have its pid.
    await asPid(1000, async () => {
      live = new Set([process.pid])
      const { run } = await started()
      starterGone()
      expect(await harness().running()).toMatchObject([{ pid: run.pid, left: true }])
    })
  })

  it('counts what the looks took, and a clock set back does not lengthen it', async () => {
    await started({ timeMs: 2 * DAY })
    const slow = engineRuns(dataDir, undefined, { ...deps, exists: (pid) => { clock += 2_500; return live.has(pid) } })
    expect(await slow.hold('codex', 15_000)).toHaveProperty('busy')
    expect(slept.length).toBeLessThan(10)
    slept = []
    clock += DAY
    tick = () => { clock -= 10 * MINUTE }
    expect(await harness().hold('codex', 15_000)).toHaveProperty('busy')
    expect(slept).toHaveLength(60)
  })

  it('is none for one the clock was set back beneath: nothing says when its time is up', async () => {
    const { began, run } = await started()
    // The clocks of two processes are this far apart at most: one that has just begun is in time.
    clock = began - 2_000
    expect(await harness().hold('codex', 0)).toHaveProperty('busy.left', false)
    clock = began - 2_001
    const busy = { engine: 'codex', words: 'plugin add', pid: run.pid, began, left: true }
    expect(await harness().start(ask({ waitMs: 15_000 }), () => command())).toEqual({ busy })
    expect(slept).toEqual([])
    expect(await harness().look()).toBe(1)
    live.delete(run.pid)
    await harness().look()
    expect(lines).toEqual([`[engine] codex plugin add ended after 1 minute · pid ${run.pid}`])
  })

  it('judges each process once, and from then on asks only whether it is there', async () => {
    const { run } = await started()
    const judged: number[] = []
    const asked: number[] = []
    const runs = engineRuns(dataDir, undefined, {
      ...deps,
      runs: async (pid) => { judged.push(pid); return live.has(pid) },
      exists: (pid) => { asked.push(pid); return live.has(pid) },
    })
    expect(await runs.hold('codex', 15_000)).toHaveProperty('busy')
    expect(judged.sort()).toEqual([run.pid, process.pid].sort())
    expect(asked).toHaveLength(60 * 2)
    // The next call's are its own: by then the pid can be another's.
    await runs.hold('codex', 0)
    expect(judged).toHaveLength(4)
    tick = () => { live.delete(run.pid) }
    expect(await runs.hold('codex', 15_000)).toBeNull()
  })

  it.skipIf(onWindows)('as Linux, ends when one that was judged has ended and waits to be reaped (real)', async () => {
    let state = 'S'
    const stat = (pid: number): string => `${pid} (node) ${pid === process.ppid ? state : 'S'} ${'1 '.repeat(16)}1 0 100`
    write([entry({ pid: process.ppid })])
    tick = () => { state = 'Z' }
    expect(await asPlatform('linux', () => realTable({ stat }).hold('codex', 15_000))).toBeNull()
    expect(slept).toEqual([250])
  })
})

describe('hold', () => {
  it('an engine nothing runs of is free, and nothing is written', async () => {
    expect(await harness().hold('codex', 15_000)).toBeNull()
    expect(readdirSync(dataDir)).toEqual([])
    await started({ engine: 'claude' })
    const text = readFileSync(file, 'utf8')
    expect(await harness().hold('codex', 15_000)).toBeNull()
    expect(readFileSync(file, 'utf8')).toBe(text)
  })

  it('waits its turn as start does', async () => {
    const { run } = await started()
    expect(await harness().hold('codex', 15_000)).toMatchObject({ busy: { pid: run.pid } })
    expect(slept).toHaveLength(60)
    tick = () => { live.delete(run.pid) }
    expect(await harness().hold('codex', 15_000)).toBeNull()
    expect(slept).toHaveLength(61)
  })

  it.skipIf(onWindows || asRoot)('a record that cannot be read is said', async () => {
    quiet()
    write([])
    chmodSync(file, 0)
    expect(await harness().hold('codex', 0)).toEqual({ unrecorded: 'EACCES' })
  })
})

describe('what ended', () => {
  it.each<[string, () => Promise<unknown>]>([
    ['look', () => harness().look()],
    ['start', () => harness().start(ask({ engine: 'claude' }), () => command(fakePid(77)))],
    ['hold', () => harness().hold('claude', 0)],
  ])('leaves at the next call, its output folder with it (%s)', async (_, call) => {
    const { id, run } = await started()
    output(id, 'out', 1)
    live.delete(run.pid)
    await call()
    expect(record().filter((each) => each.id === id)).toEqual([])
    expect(existsSync(outputFolder(dataDir, id))).toBe(false)
    // It had not been left: no line.
    expect(lines).toEqual([])
  })

  it('what runs stays, and look counts what is left', async () => {
    const { id } = await started()
    await started({ engine: 'claude', timeMs: DAY })
    output(id, 'out', 1)
    expect(await harness().look()).toBe(0)
    clock += MINUTE
    expect(await harness().look()).toBe(1)
    clock += DAY
    expect(await harness().look()).toBe(2)
    expect(record()).toHaveLength(2)
    expect(existsSync(outputFolder(dataDir, id))).toBe(true)
  })

  it.skipIf(onWindows)('a pid that is another process by now leaves, by its start (real)', async () => {
    const start = processStartMarker(process.pid)!
    const mine = entry({ pid: process.pid, start })
    const reused = entry({ pid: process.pid, start: `${start.split(':')[0]}:another`, engine: 'claude' })
    write([mine, reused])
    expect(await realTable().running()).toEqual([named(mine, false)])
    await realTable().look()
    expect(record()).toEqual([mine])
  })

  // A clock set forward beneath a process that had begun: the entry's time is before the process's own start.
  it.each<[string, () => Promise<ProcessRow[] | null>]>([
    ['its start is the one that was saved', async () => [row(DAY)]],
    ['its start is not given', async () => [{ ...row(DAY), startMarker: '' }]],
    ['it is not in the table', async () => [row(DAY, 1)]],
    ['there is no table', async () => null],
    ['the table cannot be read', async () => { throw new Error('no table') }],
  ])('as Windows, a pid stays when %s (real)', async (_, table) => {
    const mine = entry({ pid: process.pid, start: startAt(DAY), byStart: startAt(DAY) })
    write([mine])
    setProcessTableSource(table)
    await asWindows(async () => {
      expect(await realTable().running()).toEqual([named(mine, false)])
      await realTable().look()
    })
    expect(record()).toEqual([mine])
  })

  it('as Windows, a pid whose start was not saved stays, and no table is read (real)', async () => {
    const mine = entry({ pid: process.pid })
    write([mine])
    const table = vi.fn(async () => [row(DAY)])
    setProcessTableSource(table)
    await asWindows(async () => {
      expect(await realTable().running()).toEqual([named(mine, false)])
      await realTable().look()
    })
    expect(record()).toEqual([mine])
    expect(table).not.toHaveBeenCalled()
  })

  // A millisecond from the one that was saved.
  it.each<[string, number, () => Promise<ProcessRow[] | null>]>([
    ['that is another process by now leaves, by its exact start (later)', process.pid, async () => [row(1)]],
    ['that is another process by now leaves, by its exact start (earlier)', process.pid, async () => [row(-1)]],
    ['no process has leaves', GONE, async () => null],
  ])('as Windows, a pid %s (real)', async (_, pid, table) => {
    write([entry({ pid, start: startAt(0) })])
    setProcessTableSource(table)
    await asWindows(async () => {
      expect(await realTable().running()).toEqual([])
      await realTable().look()
    })
    expect(record()).toEqual([])
  })

  it('as Windows, a starter whose pid is another process by now is gone, by its exact start (real)', async () => {
    const mine = entry({ pid: process.ppid, byStart: startAt(0) })
    write([mine])
    for (const [ms, left] of [[0, false], [1, true]] as const) {
      setProcessTableSource(async () => [row(ms)])
      expect(await asWindows(() => realTable().running())).toEqual([named(mine, left)])
    }
  })

  describe.each<[string, NodeJS.Platform, string | null, string, boolean]>([
    ['Linux, one that waits to be reaped', 'linux', 'Z', '1', false],
    ['Linux, one that waits to be reaped, its threads gone', 'linux', 'Z', '0', false],
    ['Linux, one whose first thread alone ended', 'linux', 'Z', '2', true],
    ['Linux, one with many threads, whose first alone ended', 'linux', 'Z', '10', true],
    ['Linux, one whose threads are not said', 'linux', 'Z', '', true],
    ['Linux, one whose threads are no number', 'linux', 'Z', '?', true],
    ['Linux, one that is dead', 'linux', 'X', '2', false],
    ['Linux, one that sleeps', 'linux', 'S', '1', true],
    ['Linux, one whose state cannot be read', 'linux', null, '', true],
    ['macOS, one whose state nobody asks', 'darwin', 'Z', '1', true],
  ])('as %s', (_, platform, state, threads, stays) => {
    // A process that is there and is not this one, its starter. Its name may hold what reads as a state.
    const pid = process.ppid
    const stat = (asked: number): string => {
      if (asked !== pid) return `${asked} (node) S ${'1 '.repeat(16)}1 0 100`
      if (state === null) throw refused('EACCES')
      // The state, 16 fields that are not asked, then the threads; a line cut short ends before them.
      return `${pid} (a) Z (b) S) ${state} ${'1 '.repeat(16)}${threads && `${threads} 0 100`}\n`
    }

    it.skipIf(onWindows)(stays ? 'runs' : 'has ended', async () => {
      const mine = entry({ pid })
      write([mine])
      await asPlatform(platform, async () => {
        expect(await realTable({ stat }).running()).toEqual(stays ? [named(mine, false)] : [])
        await realTable({ stat }).look()
      })
      expect(record()).toEqual(stays ? [mine] : [])
    })
  })

  it('the lock\'s holder killed under it: the next start goes on (real)', async () => {
    writeFileSync(at('go'), '')
    const { child, ended } = harnessProcess('a', `
      await runs.start(ask, () => {
        writeFileSync(at('holds'), '')
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60000)
        return { pid: null }
      })`)
    await soon(() => expect(existsSync(at('holds'))).toBe(true))
    child.kill('SIGKILL')
    await ended
    // As it left it: the lock, and an entry with no pid whose starter is gone.
    expect(existsSync(lock)).toBe(true)
    expect(record()).toMatchObject([{ pid: null, by: child.pid }])
    const made = await engineRuns(dataDir).start(ask(), () => ({ pid: process.pid }))
    expect(made).toMatchObject({ id: expect.any(String), run: { pid: process.pid } })
    expect(record()).toMatchObject([{ pid: process.pid, by: process.pid }])
    expect(existsSync(lock)).toBe(false)
  })

  it('as Windows, the lock of a pid that is another process by now is taken over (real)', async () => {
    writeFileSync(lock, JSON.stringify({ pid: process.pid, since: clock - MINUTE }))
    setProcessTableSource(async () => [row(2_001 - MINUTE)])
    expect(await asWindows(() => realTable().start(ask(), () => ({ pid: process.pid })))).toMatchObject({ id: expect.any(String) })
    await soon(() => expect(record()).toMatchObject([{ start: startAt(2_001 - MINUTE) }]))
  })

  it.each<[string, number]>([
    ['it started no later than 2 s after the lock was made', 2_000 - MINUTE],
    ['it started later than the time is, which says only that the clock was set back', 1],
  ])('as Windows, the lock of a pid holds when %s (real)', async (_, ms) => {
    writeFileSync(lock, JSON.stringify({ pid: process.pid, since: clock - MINUTE }))
    setProcessTableSource(async () => [row(ms)])
    let waited = 0
    const time = vi.spyOn(performance, 'now').mockImplementation(() => (waited += 500))
    const start = vi.fn(() => ({ pid: process.pid }))
    expect(await asWindows(() => realTable().start(ask(), start))).toEqual({ unrecorded: 'EBUSY' })
    time.mockRestore()
    expect(start).not.toHaveBeenCalled()
  })

  it('as Windows, the exact starts are saved after the pid, and nothing waits for them (real)', async () => {
    const { id, say } = await startedAsWindows()
    const [first] = record()
    expect(first).toMatchObject({ id, pid: process.ppid, start: '' })
    say(exactStarts())
    await soon(() => {
      expect(record()).toEqual([{ ...first, start: startAt(7), byStart: EXACT }])
      expect(existsSync(lock)).toBe(false)
    })
    // This process's own is known from then on.
    await asWindows(() => realTable().start(ask({ engine: 'claude' }), () => ({ pid: process.ppid })))
    expect(record()[1]).toMatchObject({ engine: 'claude', start: '', byStart: EXACT })
  })

  it('as Windows, the exact starts that cannot be saved leave the pid that could not be either, and are saved with it (real)', async () => {
    noRoom(2)
    const { id, say } = await startedAsWindows()
    let refusals = 0
    const save = disk.before!
    disk.before = (call, path) => { try { save(call, path) } catch (error) { refusals++; throw error } }
    say(exactStarts())
    await soon(() => expect([refusals, existsSync(lock)]).toEqual([1, false]))
    expect(record()).toMatchObject([{ id, pid: null, start: '' }])
    disk.before = null
    await realTable().look()
    expect(record()).toMatchObject([{ id, pid: process.ppid, start: startAt(7), byStart: EXACT }])
  })

  it('as Windows, the exact starts that come as the record is written are not taken for what that wrote (real)', async () => {
    const { id, say } = await startedAsWindows()
    write([...record(), entry({ engine: 'claude', pid: GONE })])
    disk.before = (call, path) => {
      if (call !== 'open' || !isSave(path)) return
      disk.before = null
      say(exactStarts())
    }
    await realTable().look()
    await soon(() => {
      expect(record()).toMatchObject([{ id, start: startAt(7) }])
      expect(existsSync(lock)).toBe(false)
    })
  })

  it.each<[string, (id: string) => unknown]>([
    ['its end was said', (id) => harness().ended(id)],
    ['the record went', () => rmSync(file)],
    ['the data folder went', () => rmSync(dataDir, { recursive: true })],
  ])('as Windows, once %s the exact starts make nothing (real)', async (_, act) => {
    const { id, say } = await startedAsWindows()
    await act(id)
    const opened = opens()
    say(exactStarts())
    await new Promise((done) => { setImmediate(done) })
    expect(opened).toEqual([])
  })

  it('as Windows, the record gone just before the exact starts are saved is not made again (real)', async () => {
    const { say } = await startedAsWindows()
    beforeTheLock(() => rmSync(file))
    say(exactStarts())
    await soon(() => expect(readdirSync(dataDir)).toEqual([]))
  })

  it('as Windows, with no process table nothing is saved after the pid (real)', async () => {
    const { say } = await startedAsWindows()
    const opened = opens()
    say(null)
    await new Promise((done) => { setImmediate(done) })
    expect(opened).toEqual([])
  })

  it.skipIf(onWindows)('off Windows, the lock of a live pid holds whatever the process table would say, which is not read (real)', async () => {
    writeFileSync(lock, JSON.stringify({ pid: process.pid, since: clock - MINUTE }))
    const table = vi.fn(async () => [row(2_001 - MINUTE)])
    setProcessTableSource(table)
    let waited = 0
    const time = vi.spyOn(performance, 'now').mockImplementation(() => (waited += 500))
    expect(await realTable().start(ask(), () => ({ pid: process.pid }))).toEqual({ unrecorded: 'EBUSY' })
    time.mockRestore()
    expect(table).not.toHaveBeenCalled()
  })

  it('one looked at before its pid was written, its starter gone right after that, runs', async () => {
    const mine = entry({ pid: null, by: fakePid(4243) })
    write([mine])
    const written = (): void => beforeTheLock(() => { write([{ ...mine, pid: fakePid(4242) }]); live.add(fakePid(4242)) })
    written()
    await harness().look()
    expect(record()).toEqual([{ ...mine, pid: fakePid(4242) }])
    write([mine])
    written()
    const start = vi.fn(() => command())
    expect(await harness().start(ask(), start)).toMatchObject({ busy: { pid: fakePid(4242), left: true } })
    expect(start).not.toHaveBeenCalled()
  })

  it('an entry with no pid counts while its starter lives, and leaves once it is gone, with no line', async () => {
    write([entry({ pid: null, by: fakePid(4242) })])
    live.add(fakePid(4242))
    expect(await harness().hold('codex', 0)).toHaveProperty('busy.pid', null)
    live.delete(fakePid(4242))
    expect(await harness().hold('codex', 0)).toBeNull()
    expect(record()).toEqual([])
    expect(lines).toEqual([])
  })

  it('a left command found ended is logged once', async () => {
    await started({}, fakePid(123))
    clock += 12 * MINUTE
    live.delete(fakePid(123))
    await Promise.all([harness().look(), harness().look()])
    await harness().look()
    expect(lines).toEqual([`[engine] codex plugin add ended after 12 minutes · pid ${fakePid(123)}`])
  })

  it('so is one whose starter was gone, its time not up', async () => {
    await started({ engine: 'claude', words: 'plugin marketplace update' }, fakePid(123))
    starterGone()
    live.delete(fakePid(123))
    await harness().look()
    expect(lines).toEqual([`[engine] claude plugin marketplace update ended after 1 minute · pid ${fakePid(123)}`])
  })
})

describe('its end, said by its starter', () => {
  it('takes its entry and its output files, and no other\'s', async () => {
    const [first, second] = [await started(), await started({ engine: 'claude' })]
    for (const { id } of [first, second]) output(id, 'out', 1)
    expect(await harness().ended(first.id)).toEqual({ emptied: false })
    expect(record()).toMatchObject([{ id: second.id }])
    expect([existsSync(outputFolder(dataDir, first.id)), existsSync(outputFolder(dataDir, second.id))]).toEqual([false, true])
    expect(lines).toEqual([])
    // Once more, as when another call had taken it out by then.
    expect(await harness().ended(first.id)).toEqual({ emptied: false })
  })

  it('is logged when it was left', async () => {
    const { id } = await started({}, fakePid(123))
    clock += 12 * MINUTE
    await harness().ended(id)
    await harness().look()
    expect(lines).toEqual([`[engine] codex plugin add ended after 12 minutes · pid ${fakePid(123)}`])
  })

  it('so is it once the clock was set back beneath it', async () => {
    const { id } = await started({}, fakePid(123))
    clock -= DAY
    await harness().ended(id)
    expect(lines).toEqual([`[engine] codex plugin add ended after 1 minute · pid ${fakePid(123)}`])
  })

  it('after the data folder is gone makes no file and no folder, and neither does a look', async () => {
    const { id } = await started()
    output(id, 'out', 1)
    rmSync(dataDir, { recursive: true })
    // Nothing is left to say its output was not emptied.
    expect(await harness().ended(id)).toEqual({ emptied: true })
    expect(await harness().look()).toBe(0)
    expect(await harness().running()).toEqual([])
    expect(await harness().hold('codex', 0)).toBeNull()
    expect(existsSync(dataDir)).toBe(false)
    expect(existsSync(outputFolder(dataDir, id))).toBe(false)
  })

  it('after the record alone is gone makes no file, not for a moment', async () => {
    const { id } = await started()
    rmSync(file)
    const opened = opens()
    expect(await harness().ended(id)).toEqual({ emptied: true })
    expect(await harness().look()).toBe(0)
    expect(opened).toEqual([])
    expect(readdirSync(dataDir)).toEqual([])
  })

  it('as the record goes makes no file', async () => {
    const { id } = await started()
    beforeTheLock(() => rmSync(file))
    expect(await harness().ended(id)).toEqual({ emptied: true })
    expect(readdirSync(dataDir)).toEqual([])
    const { run } = await started()
    live.delete(run.pid)
    beforeTheLock(() => rmSync(file))
    expect(await harness().look()).toBe(0)
    expect(readdirSync(dataDir)).toEqual([])
  })

  it.skipIf(onWindows || asRoot)('a record that cannot be read does not say its output was whole', async () => {
    quiet()
    const { id } = await started()
    chmodSync(file, 0)
    expect(await harness().ended(id)).toEqual({ emptied: true, owed: true })
  })

  it('a record that is there and not read again says it was whole, with no lock', async () => {
    const { id, run } = await started()
    live.delete(run.pid)
    await harness().look()
    const opened = opens()
    expect(await harness().ended(id)).toEqual({ emptied: false })
    expect(opened).toEqual([])
  })
})

describe('its output folder', () => {
  const outputs = (): string => join(dataDir, 'engine-output')

  it('is in the data folder, named by its entry, whatever the temporary folder is', async () => {
    for (const name of ['TMPDIR', 'TEMP', 'TMP']) vi.stubEnv(name, at('nowhere'))
    const { id } = await started()
    expect(outputFolder(dataDir, id)).toBe(join(dataDir, 'engine-output', id))
  })

  it('goes with its entry, and the folder of them all once it is empty', async () => {
    const [first, second] = [await started(), await started({ engine: 'claude' })]
    for (const { id } of [first, second]) output(id, 'out', 1)
    await harness().ended(first.id)
    expect(readdirSync(outputs())).toEqual([second.id])
    live.delete(second.run.pid)
    await harness().look()
    expect(existsSync(outputs())).toBe(false)
  })

  it('that could not be removed goes at the next start; one that has an entry of any kind stays', async () => {
    const ofAnother = entry({ kind: 'signIn' })
    const [left, another] = [randomUUID(), String(ofAnother.id)]
    for (const id of [left, another]) output(id, 'out', 1)
    writeFileSync(join(outputs(), 'not-ours'), '')
    write([ofAnother])
    const { id } = await started()
    output(id, 'out', 1)
    await started({ engine: 'claude' })
    expect(readdirSync(outputs()).sort()).toEqual([another, id, 'not-ours'].sort())
  })

  it.skipIf(onWindows)('that is elsewhere, by a link in its place, is not looked in for what could not be removed', async () => {
    const elsewhere = folder('elsewhere')
    const id = randomUUID()
    mkdirSync(join(elsewhere, id))
    symlinkSync(elsewhere, outputs())
    await started()
    expect(existsSync(join(elsewhere, id))).toBe(true)
  })
})

describe('another boot of the computer', () => {
  it.each<[string, Row, boolean]>([
    ['the same id', { boot: BOOT }, true],
    ['another id: it has ended', { boot: 'linux:another' }, false],
    ['a computer that has run longer than it had then', { uptime: 4_990 }, true],
    ['one that has run as long, by the second', { uptime: 5_002 }, true],
    ['one that has run less: it has ended', { uptime: 5_003 }, false],
    ['nothing saved', {}, true],
  ])('is told by what its entry has of it: %s', async (_, saved, stays) => {
    const mine = entry(saved)
    write([mine])
    live.add(fakePid(4242))
    expect(await harness().running()).toEqual(stays ? [named(mine, false)] : [])
    const made = await harness().start(ask(), () => command())
    expect(made).toHaveProperty(stays ? 'busy' : 'id')
    expect(record()).toMatchObject([stays ? mine : { pid: fakePid(1000) }])
  })

  it('what this process may not ask of it ends nothing', async () => {
    const [byId, byTime] = [entry({ boot: 'linux:another' }), entry({ uptime: 9_000, engine: 'claude', began: clock + 1, until: clock + MINUTE })]
    write([byId, byTime])
    live.add(fakePid(4242))
    boot = null
    up = null
    expect(await harness().running()).toEqual([named(byId, false), named(byTime, false)])
  })

  it('its starter is gone with it: its output was emptied and nobody is to hear it', async () => {
    write([entry({ boot: 'linux:another', emptied: true })])
    expect(await harness().look()).toBe(0)
    expect(record()).toEqual([])
  })

  it.each<[string, string | null, number | null, Row]>([
    ['its id', BOOT, 5_000, { boot: BOOT }],
    ['how long it has run, with no id', null, 5_000, { uptime: 5_000 }],
    ['nothing, with neither', null, null, {}],
  ])('an entry is written with %s', async (_, id, seconds, saved) => {
    boot = id
    up = seconds
    await started({}, fakePid(123))
    const { boot: wroteId, uptime } = record()[0]!
    expect({ ...(wroteId !== undefined && { boot: wroteId }), ...(uptime !== undefined && { uptime }) }).toEqual(saved)
  })

  it('with no id but the time it began, which a clock that is set moves, it is told by how long it has run; it is asked once', async () => {
    const currentBootId = vi.fn(() => 'time:1764460800')
    vi.doMock('./bootId.js', () => ({ currentBootId }))
    vi.resetModules()
    try {
      const { engineRuns: own } = await import('./engineRuns.js')
      const { boot: _, ...others } = deps
      const runs = own(dataDir, undefined, others)
      await runs.start(ask(), () => command())
      expect(record()).toMatchObject([{ uptime: 5_000 }])
      expect(record()[0]).not.toHaveProperty('boot')
      await runs.running()
      expect(currentBootId).toHaveBeenCalledOnce()
    } finally {
      vi.doUnmock('./bootId.js')
      vi.resetModules()
    }
  })

  it('this one is told by the system\'s own id, never by the time (real)', async () => {
    await realTable().start(ask(), () => ({ pid: process.pid }))
    const [{ boot: id, uptime }] = record() as [Row]
    if (onWindows) expect([id, typeof uptime]).toEqual([undefined, 'number'])
    else expect([id, uptime]).toEqual([expect.stringMatching(/^(linux|macos):[0-9a-fA-F-]{36}$/), undefined])
  })
})

describe('what cannot be recorded is not started', () => {
  const start = vi.fn(() => command())
  beforeEach(() => { start.mockClear() })
  const unrecorded = async (code: string): Promise<void> => {
    expect(await harness().start(ask(), start)).toEqual({ unrecorded: code })
    expect(start).not.toHaveBeenCalled()
  }

  it.skipIf(onWindows || asRoot)('a data folder with no write permission', async () => {
    chmodSync(dataDir, 0o500)
    await unrecorded('EACCES')
  })

  it.skipIf(onWindows || asRoot)('a record that cannot be read', async () => {
    quiet()
    write([])
    chmodSync(file, 0)
    await unrecorded('EACCES')
  })

  it('a data folder that is a file', async () => {
    rmSync(dataDir, { recursive: true })
    writeFileSync(dataDir, '')
    await unrecorded('EEXIST')
  })

  it('a lock not had in 5 s', async () => {
    writeFileSync(lock, JSON.stringify({ pid: process.pid }))
    let waited = 0
    const time = vi.spyOn(performance, 'now').mockImplementation(() => (waited += 500))
    await unrecorded('EBUSY')
    time.mockRestore()
    expect(waited).toBeGreaterThanOrEqual(5_000)
    expect(waited).toBeLessThan(8_000)
    expect(existsSync(file)).toBe(false)
  })

  it('a full disk', async () => {
    noRoom()
    await unrecorded('ENOSPC')
    expect(readdirSync(dataDir)).toEqual([])
  })

  it('a record a power cut emptied is started over: what was in it ended too', async () => {
    quiet()
    writeFileSync(file, '')
    await started()
    expect(record()).toHaveLength(1)
  })

  it('a data folder that is not there yet is made', async () => {
    rmSync(dataDir, { recursive: true })
    await started()
    expect(record()).toHaveLength(1)
    if (!onWindows) expect(statSync(dataDir).mode & 0o777).toBe(0o700)
  })
})

describe('a start', () => {
  it('is called with its entry written and the lock held, and completed after', async () => {
    const made = await harness().start(ask(), (id) => {
      expect(record()).toMatchObject([{ id, pid: null, by: process.pid, began: clock, until: clock + MINUTE }])
      expect(existsSync(lock)).toBe(true)
      clock += 3_000
      return command(fakePid(123))
    })
    expect(made).toEqual({ id: record()[0]!.id, began: clock, run: { pid: fakePid(123) } })
    // Its time starts once it runs.
    expect(record()).toMatchObject([{ pid: fakePid(123), began: clock, until: clock + MINUTE }])
    expect(existsSync(lock)).toBe(false)
  })

  it('that throws leaves no entry and throws on', async () => {
    const failed = new Error('no program')
    let made = ''
    await expect(harness().start(ask(), (id) => {
      output(id, 'out', 1)
      made = outputFolder(dataDir, id)
      throw failed
    })).rejects.toBe(failed)
    expect(record()).toEqual([])
    expect(existsSync(made)).toBe(false)
    expect(existsSync(lock)).toBe(false)
  })

  it('with no pid leaves no entry', async () => {
    expect(await harness().start(ask(), () => ({ pid: null }))).toMatchObject({ id: expect.any(String), run: { pid: null } })
    expect(record()).toEqual([])
  })

  describe('whose pid cannot be written', () => {
    let made: Begun
    beforeEach(async () => {
      noRoom(2)
      made = await harness().start(ask(), () => { clock += 3_000; return command(fakePid(123)) }) as Begun
      expect(record()).toMatchObject([{ id: made.id, pid: null }])
    })

    it('is known by it here, whatever the record says', async () => {
      expect(await harness().running()).toMatchObject([{ pid: fakePid(123), began: made.began, left: false }])
      live.delete(fakePid(123))
      expect(await harness().running()).toEqual([])
    })

    it.each<[string, () => Promise<unknown>]>([
      ['a look', () => harness().look()],
      ['a call beside it', () => harness().start(ask({ engine: 'claude' }), () => command())],
      ['another\'s end', async () => { write([...record(), entry({ engine: 'claude', pid: GONE })]); await harness().look() }],
    ])('has it written at the next step that writes: %s', async (_, step) => {
      disk.before = null
      await step()
      expect(record()[0]).toMatchObject({ id: made.id, pid: fakePid(123), start: expect.any(String), began: made.began, until: made.began + MINUTE })
      const opened = opens()
      await harness().look()
      expect(opened).toEqual([])
    })

    it('is tried again while the disk is full, and keeps what another process said of it', async () => {
      await expect(harness().look()).rejects.toMatchObject({ code: 'ENOSPC' })
      disk.before = null
      write(record().map((row) => ({ ...row, emptied: true })))
      await harness().look()
      expect(record()).toMatchObject([{ id: made.id, pid: fakePid(123), emptied: true }])
    })

    it('leaves once its end is said, and is not written after', async () => {
      disk.before = null
      await harness().ended(made.id)
      expect(record()).toEqual([])
      expect(await harness().look()).toBe(0)
      expect(record()).toEqual([])
    })
  })

  it.each<[string, () => Promise<unknown>]>([
    ['its start threw', () => harness().start(ask(), () => { throw new Error('no program') }).catch(() => {})],
    ['it had no pid', () => harness().start(ask(), () => ({ pid: null }))],
    ['its end was said', async () => harness().ended((await started()).id)],
  ])('whose entry cannot be taken out then does not hold its engine after (%s)', async (_, call) => {
    noRoom(2)
    await call()
    expect(record()).toMatchObject([{ pid: null }])
    disk.before = null
    expect(await harness().hold('codex', 0)).toBeNull()
    expect(record()).toEqual([])
  })

  it('its output is gone before its end is saved: that needs the room', async () => {
    const { id } = await started()
    output(id, 'out', 1)
    let left: boolean | null = null
    disk.before = (call, path) => { if (call === 'open' && path === lock) left = existsSync(outputFolder(dataDir, id)) }
    await harness().ended(id)
    expect(left).toBe(false)
  })

  it.each<[string, () => { pid: null }]>([
    ['threw', () => { throw new Error('no program') }],
    ['had no pid', () => ({ pid: null })],
  ])('that %s has its output removed first: taking its entry out needs the room', async (_, act) => {
    let left: boolean | null = null
    await harness().start(ask(), (id) => {
      output(id, 'out', 1)
      disk.before = (call, path) => { if (call === 'open' && isSave(path)) left = existsSync(outputFolder(dataDir, id)) }
      return act()
    }).catch(() => {})
    expect(left).toBe(false)
  })

  it('whose end could not be saved is owed, and counted by a look while it is in the record', async () => {
    const [mine, other] = [await started({}, fakePid(123)), await started({ engine: 'claude' }, fakePid(124))]
    live.delete(fakePid(124))
    quiet()
    // Said as the other's is taken out, the record not to be read: the look has judged both by then.
    let said: unknown
    disk.removing = async (path) => {
      if (path !== outputFolder(dataDir, other.id)) return
      const whole = readFileSync(file)
      rmSync(file)
      mkdirSync(file)
      said = await harness().ended(mine.id)
      rmSync(file, { recursive: true })
      writeFileSync(file, whole)
    }
    expect(await harness().look()).toBe(1)
    expect(said).toEqual({ emptied: true, owed: true })
    expect(record()).toMatchObject([{ id: mine.id }])
    expect(await harness().look()).toBe(0)
    expect(record()).toEqual([])
  })
})

describe('what a left command wrote', () => {
  const size = (path: string): number => statSync(path).size
  const EMPTIED = `[engine] codex plugin add wrote over 16 MiB, its output was emptied · pid ${fakePid(123)}`

  it('past 16 MiB is emptied, saved first and logged once; in time it is kept', async () => {
    const { id } = await started({}, fakePid(123))
    const [over, full] = [output(id, 'out', 16 * MIB + 1), output(id, 'err', 16 * MIB)]
    await harness().look()
    expect([size(over), size(full)]).toEqual([16 * MIB + 1, 16 * MIB])
    expect(record()[0]).not.toHaveProperty('emptied')
    clock += MINUTE
    let saved: unknown = 'not cut'
    disk.before = (call) => {
      if (call !== 'cut') return
      disk.before = null
      saved = record()[0]!.emptied
    }
    expect(await harness().look()).toBe(1)
    expect(saved).toBe(true)
    expect([size(over), size(full)]).toEqual([0, 16 * MIB])
    expect(lines).toEqual([EMPTIED])
    truncateSync(over, 16 * MIB + 1)
    await harness().start(ask({ engine: 'claude' }), () => command())
    expect(size(over)).toBe(0)
    expect(lines).toEqual([EMPTIED])
  })

  it('is emptied at the next call, whichever, and for one whose starter is gone', async () => {
    const { id } = await started({}, fakePid(123))
    const over = output(id, 'out', 16 * MIB + 1)
    starterGone()
    expect(await harness().hold('codex', 0)).toHaveProperty('busy')
    expect(size(over)).toBe(0)
    expect(lines).toEqual([EMPTIED])
  })

  it.skipIf(onWindows)('a link at its path is not followed', async () => {
    const [first, second] = [await started(), await started({ engine: 'claude' })]
    mkdirSync(outputFolder(dataDir, first.id), { recursive: true })
    const [target, elsewhere] = [at('target'), folder('elsewhere')]
    for (const path of [target, join(elsewhere, 'out')]) { writeFileSync(path, ''); truncateSync(path, 16 * MIB + 1) }
    symlinkSync(target, join(outputFolder(dataDir, first.id), 'out'))
    symlinkSync(elsewhere, outputFolder(dataDir, second.id))
    clock += MINUTE
    expect(await harness().look()).toBe(2)
    expect([size(target), size(join(elsewhere, 'out'))]).toEqual([16 * MIB + 1, 16 * MIB + 1])
    expect(lines).toEqual([])
    // Nor when they go.
    for (const { id } of [first, second]) await harness().ended(id)
    expect([size(target), size(join(elsewhere, 'out'))]).toEqual([16 * MIB + 1, 16 * MIB + 1])
  })

  describe('on a full disk', () => {
    /** There is no room for the lock or for the record, as [needs] says, while anything is in [taken]: what was tried. */
    function full(taken: string, needs: string, code = 'ENOSPC'): string[] {
      const tried: string[] = []
      disk.before = (call, path) => {
        if (call === 'cut' || !(needs === 'the lock' ? path === lock : isSave(path))) return
        tried.push(path)
        if (existsSync(taken) && size(taken) > 0) throw refused(code)
      }
      return tried
    }

    it.each([
      ['the lock', 'this process', 'ENOSPC'], ['the record', 'this process', 'ENOSPC'], ['the lock', 'one that is gone', 'ENOSPC'],
      ['the record', 'one that is gone', 'ENOSPC'], ['the record', 'this process', 'EDQUOT'],
    ])('is emptied, then saved as that: no room for %s, its starter %s (%s)', async (needs, starter, code) => {
      const { id } = await started({}, fakePid(123))
      const over = output(id, 'out', 16 * MIB + 1)
      clock += MINUTE
      // Another process than this one.
      if (starter === 'one that is gone') write(record().map((row) => ({ ...row, by: GONE })))
      full(over, needs, code)
      expect(await harness().look()).toBe(1)
      expect(size(over)).toBe(0)
      expect(record()).toMatchObject([{ id, emptied: true }])
      expect(lines).toEqual([EMPTIED])
      const opened = opens()
      await harness().look()
      expect(opened).toEqual([])
      expect(lines).toEqual([EMPTIED])
      expect(await harness().ended(id)).toEqual({ emptied: true })
    })

    it('is kept when its starter, another process, is to hear of it from the record', async () => {
      const theirs = entry({ by: fakePid(4243), until: clock })
      write([theirs])
      for (const pid of [fakePid(4242), fakePid(4243)]) live.add(pid)
      const over = output(String(theirs.id), 'out', 16 * MIB + 1)
      let saves = 0
      disk.before = (call, path) => { if (call === 'open' && isSave(path)) { saves++; throw refused('ENOSPC') } }
      await expect(harness().look()).rejects.toMatchObject({ code: 'ENOSPC' })
      expect(size(over)).toBe(16 * MIB + 1)
      // With nothing emptied there is no more room than before.
      expect(saves).toBe(1)
    })

    it('is kept when it could not be saved for another cause', async () => {
      const { id } = await started()
      const over = output(id, 'out', 16 * MIB + 1)
      clock += MINUTE
      full(over, 'the record', 'EACCES')
      await expect(harness().look()).rejects.toMatchObject({ code: 'EACCES' })
      expect(size(over)).toBe(16 * MIB + 1)
    })

    it('that has no room even then: its starter hears it all the same, and it is saved later', async () => {
      const [first, second] = [await started({}, fakePid(123)), await started({ engine: 'claude' })]
      for (const { id } of [first, second]) output(id, 'out', 16 * MIB + 1)
      clock += MINUTE
      noRoom()
      await expect(harness().look()).rejects.toMatchObject({ code: 'ENOSPC' })
      expect(size(join(outputFolder(dataDir, first.id), 'out'))).toBe(0)
      expect(record()[0]).not.toHaveProperty('emptied')
      expect(await harness().ended(first.id)).toEqual({ emptied: true, owed: true })
      disk.before = null
      // Found ended by another call first, it is kept for its starter.
      live.delete(second.run.pid)
      expect(await harness().look()).toBe(0)
      expect(record()).toMatchObject([{ id: second.id, emptied: true }])
      expect(await harness().ended(second.id)).toEqual({ emptied: true })
      expect(record()).toEqual([])
    })

    it('that has no room even then is saved at the next look, with nothing else to do', async () => {
      const { id } = await started({}, fakePid(123))
      output(id, 'out', 16 * MIB + 1)
      clock += MINUTE
      noRoom()
      await expect(harness().look()).rejects.toMatchObject({ code: 'ENOSPC' })
      disk.before = null
      expect(await harness().look()).toBe(1)
      expect(record()).toMatchObject([{ id, emptied: true }])
      expect(lines).toEqual([EMPTIED])
    })

    describe('by a command that has ended', () => {
      it.each(['the lock', 'the record'].flatMap((needs): Array<[string, string, () => Promise<unknown>, unknown]> => [
        [needs, 'a look', () => harness().look(), 0],
        [needs, 'its engine\'s hold', () => harness().hold('codex', 0), null],
        [needs, 'the other engine\'s start', () => harness().start(ask({ engine: 'claude' }), () => command()), expect.objectContaining({ run: { pid: fakePid(1000) } })],
      ]))('goes first, its starter gone, with no room for %s (%s)', async (needs, _, call, answer) => {
        const [theirs, other] = [entry({ by: GONE }), entry({ engine: 'claude', pid: GONE, kind: 'another' })]
        write([theirs, other])
        const [taken, kept] = [theirs, other].map(({ id }) => output(String(id), 'out', 36 * MIB)) as [string, string]
        full(taken, needs)
        expect(await call()).toEqual(answer)
        expect(existsSync(outputFolder(dataDir, String(theirs.id)))).toBe(false)
        expect(record().map(({ id }) => id)).not.toContain(theirs.id)
        expect(lines).toEqual([`[engine] codex plugin list ended after 1 minute · pid ${fakePid(4242)}`])
        expect(size(kept)).toBe(36 * MIB)
      })

      it.each(['the lock', 'the record'])('goes first, its end said by this process and its folder not removed then, with no room for %s', async (needs) => {
        const { id } = await started()
        const taken = output(id, 'out', 36 * MIB)
        full(taken, needs)
        disk.removing = async () => { throw refused('EBUSY') }
        expect(await harness().ended(id)).toEqual({ emptied: false, owed: true })
        disk.removing = null
        expect(await harness().look()).toBe(0)
        expect(existsSync(outputFolder(dataDir, id))).toBe(false)
        expect(record()).toEqual([])
      })

      it.each([
        ['another process that lives', fakePid(4243)], ['this process, which has not said its end', process.pid],
      ])('is kept, its starter %s: it may be reading it', async (_, by) => {
        const theirs = entry({ by, until: clock })
        write([theirs])
        live.add(by)
        const taken = output(String(theirs.id), 'out', 36 * MIB)
        const tried = full(taken, 'the record')
        await expect(harness().look()).rejects.toMatchObject({ code: 'ENOSPC' })
        expect(size(taken)).toBe(36 * MIB)
        expect(record()).toEqual([theirs])
        expect(tried).toHaveLength(1)
      })

      it('is kept, its starter gone, when there is no lock for another cause', async () => {
        const theirs = entry({ by: GONE })
        write([theirs])
        const taken = output(String(theirs.id), 'out', 36 * MIB)
        full(taken, 'the lock', 'EACCES')
        await expect(harness().look()).rejects.toMatchObject({ code: 'EACCES' })
        expect(size(taken)).toBe(36 * MIB)
      })

      it('is kept when it runs after all: its pid was written after the look, its starter gone right after that', async () => {
        const mine = entry({ pid: null, by: GONE })
        write([mine])
        const taken = output(String(mine.id), 'out', 1)
        beforeTheLock(() => {
          write([{ ...mine, pid: fakePid(4242) }])
          live.add(fakePid(4242))
          throw refused('ENOSPC')
        })
        await expect(harness().look()).rejects.toMatchObject({ code: 'ENOSPC' })
        expect(size(taken)).toBe(1)
      })
    })
  })

  it('in time by another process\'s command that was just written is kept: nobody has judged that starter', async () => {
    const [gone, theirs] = [entry({ engine: 'claude', pid: GONE }), entry()]
    write([gone])
    const over = output(String(theirs.id), 'out', 16 * MIB + 1)
    beforeTheLock(() => { write([gone, theirs]); live.add(fakePid(4242)) })
    await harness().look()
    expect(size(over)).toBe(16 * MIB + 1)
    expect(record()).toEqual([theirs])
  })

  it.skipIf(onWindows)('a link put in its place as it is emptied is not followed', async () => {
    const { id } = await started({}, fakePid(123))
    const [over, target] = [output(id, 'out', 16 * MIB + 1), at('target')]
    writeFileSync(target, 'kept')
    clock += MINUTE
    disk.before = (call, path) => {
      if (call !== 'open' || path !== over) return
      disk.before = null
      rmSync(over)
      symlinkSync(target, over)
    }
    await harness().look()
    expect(readFileSync(target, 'utf8')).toBe('kept')
  })

  it('by a command whose pid nobody wrote is said without one, and so is its end', async () => {
    const mine = entry({ pid: null, by: fakePid(4242), words: 'plugin add', until: clock })
    write([mine])
    live.add(fakePid(4242))
    output(String(mine.id), 'out', 16 * MIB + 1)
    expect(await harness().look()).toBe(1)
    await harness().ended(String(mine.id))
    expect(lines).toEqual([
      '[engine] codex plugin add wrote over 16 MiB, its output was emptied',
      '[engine] codex plugin add ended after 1 minute',
    ])
  })

  it('its starter hears it was emptied, though another call found it ended first', async () => {
    const { id } = await started({}, fakePid(123))
    output(id, 'out', 16 * MIB + 1)
    clock += MINUTE
    await harness().look()
    live.delete(fakePid(123))
    expect(await harness().look()).toBe(0)
    expect(await harness().hold('codex', 0)).toBeNull()
    expect(await harness().running()).toEqual([])
    const next = await started()
    expect(await harness().ended(id)).toEqual({ emptied: true })
    expect(record()).toMatchObject([{ id: next.id }])
    expect(lines).toEqual([EMPTIED, `[engine] codex plugin add ended after 1 minute · pid ${fakePid(123)}`])
  })

  it('its starter has heard it, though its entry could not be taken out then', async () => {
    const { id } = await started()
    output(id, 'out', 16 * MIB + 1)
    clock += MINUTE
    await harness().look()
    noRoom()
    expect(await harness().ended(id)).toEqual({ emptied: true, owed: true })
    disk.before = null
    expect(await harness().look()).toBe(0)
    expect(record()).toEqual([])
  })

  it('with its starter gone nobody is to hear it', async () => {
    const { id } = await started({}, fakePid(123))
    output(id, 'out', 16 * MIB + 1)
    starterGone()
    await harness().look()
    live.delete(fakePid(123))
    await harness().look()
    expect(record()).toEqual([])
    expect(existsSync(outputFolder(dataDir, id))).toBe(false)
  })
})

describe('what runs', () => {
  it('is listed oldest first, each engine\'s or both\'s, without what ended', async () => {
    const young = entry({ pid: fakePid(2), engine: 'claude', began: clock - MINUTE, until: clock })
    const old = entry({ pid: fakePid(1), began: clock - DAY, until: clock - DAY + MINUTE })
    const ended = entry({ pid: GONE })
    write([young, ended, old])
    live = new Set([process.pid, fakePid(1), fakePid(2)])
    expect(await harness().running()).toEqual([named(old, true), named(young, true)])
    expect(await harness().running('claude')).toEqual([named(young, true)])
    expect(await harness().running('codex')).toEqual([named(old, true)])
    expect(record()).toEqual([young, ended, old])
    clock -= 1
    expect(await harness().running('claude')).toEqual([named(young, false)])
  })

  it('is none when the record is not there or holds nothing, which nothing is done about', async () => {
    expect(await harness().running()).toEqual([])
    expect(readdirSync(dataDir)).toEqual([])
    writeFileSync(file, 'not JSON')
    expect(await harness().running()).toEqual([])
    expect(readdirSync(dataDir)).toEqual(['engine-runs.json'])
    expect(readFileSync(file, 'utf8')).toBe('not JSON')
  })

  it('is not known when the record cannot be read', async () => {
    mkdirSync(file)
    await expect(harness().running()).rejects.toMatchObject({ failure: 'EISDIR', readFailed: true })
    expect(readdirSync(dataDir)).toEqual(['engine-runs.json'])
  })

  // A read that fails is tried again, which blocks the whole process meanwhile. A process makes a record a call: the devices'
  // own, one a scan.
  it('a record that cannot be read blocks this process at the first call on it alone, until it can be', async () => {
    quiet()
    const blocked = vi.spyOn(Atomics, 'wait')
    const unreadable = (): void => { rmSync(file, { force: true }); mkdirSync(file) }
    unreadable()
    await expect(harness().look()).rejects.toMatchObject({ failure: 'EISDIR' })
    expect(blocked).toHaveBeenCalled()
    blocked.mockClear()
    await expect(harness().look()).rejects.toMatchObject({ code: 'EISDIR' })
    expect(await harness().hold('codex', 0)).toEqual({ unrecorded: 'EISDIR' })
    expect(await harness().start(ask(), () => command())).toEqual({ unrecorded: 'EISDIR' })
    expect(await harness().ended(randomUUID())).toEqual({ emptied: true, owed: true })
    expect(blocked).not.toHaveBeenCalled()
    rmSync(file, { recursive: true })
    expect(await harness().look()).toBe(0)
    write([entry({ until: clock })])
    live.add(fakePid(4242))
    expect(await harness().look()).toBe(1)
    expect(blocked).not.toHaveBeenCalled()
    unreadable()
    await expect(harness().look()).rejects.toMatchObject({ failure: 'EISDIR' })
    expect(blocked).toHaveBeenCalled()
  })
})

describe('the file', () => {
  it('is 0600 and holds no path, argument or output', async () => {
    const { id } = await started({}, fakePid(123))
    writeFileSync(output(id, 'out', 0), 'what it said')
    await harness().look()
    const text = readFileSync(file, 'utf8')
    expect(JSON.parse(text)).toEqual([{
      id: expect.stringMatching(/^[0-9a-f-]{36}$/), kind: 'command', engine: 'codex', words: 'plugin add',
      pid: fakePid(123), start: expect.any(String), by: process.pid, byStart: onWindows ? expect.any(String) : expect.stringMatching(/./), boot: BOOT,
      began: clock, until: clock + MINUTE,
    }])
    for (const part of [dir, basename(dir), 'said', '/', '\\']) expect(text).not.toContain(part)
    if (!onWindows) expect(statSync(file).mode & 0o777).toBe(0o600)
  })
})

describe('recordRunning', () => {
  it.each([['as here', false], ['as Windows', true]])('an entry of it reads as running, until it is taken back (real, %s)', async (_, windows) => {
    const act = async (): Promise<void> => {
      const real = engineRuns(dataDir)
      const undo = recordRunning(dataDir, { engine: 'codex', words: 'plugin add', minutes: 12 })
      const other = recordRunning(dataDir, { engine: 'claude', words: 'plugin list', inTime: true })
      const [left, inTime, ...more] = await real.running()
      expect(left).toMatchObject({ engine: 'codex', words: 'plugin add', pid: process.pid, left: true })
      expect(Math.round((Date.now() - left!.began) / MINUTE)).toBe(12)
      expect(inTime).toMatchObject({ engine: 'claude', words: 'plugin list', left: false })
      expect(more).toEqual([])
      expect(await real.look()).toBe(1)
      undo()
      expect(await real.running()).toEqual([inTime])
      rmSync(dataDir, { recursive: true })
      other()
      expect(existsSync(dataDir)).toBe(false)
    }
    await (windows ? asWindows(act) : act())
  })
})

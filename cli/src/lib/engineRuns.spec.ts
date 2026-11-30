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
import { engineRuns, outputFolder, type EngineRunAsk, type EngineRuns, type EngineRunsDeps, type RunningCommand } from './engineRuns.js'
import { processStartMarker } from './processLiveness.js'
import { setProcessTableSource, type ProcessRow } from './processTable.js'

const disk = vi.hoisted(() => ({ before: null as ((call: 'open' | 'cut', path: string) => void) | null }))
vi.mock('node:fs', async (original) => {
  const actual = await original<typeof import('node:fs')>()
  return { ...actual,
    openSync: (...args: Parameters<typeof actual.openSync>) => { disk.before?.('open', String(args[0])); return actual.openSync(...args) },
    // What is cut is an open file: its path here is the file's number.
    ftruncateSync: (...args: Parameters<typeof actual.ftruncateSync>) => { disk.before?.('cut', String(args[0])); return actual.ftruncateSync(...args) },
  }
})
// The record's own write opens its temporary file so.
vi.mock('node:fs/promises', async (original) => {
  const actual = await original<typeof import('node:fs/promises')>()
  return { ...actual, open: async (...args: Parameters<typeof actual.open>) => { disk.before?.('open', String(args[0])); return actual.open(...args) } }
})

const onWindows = process.platform === 'win32'
const asRoot = process.getuid?.() === 0
const SOURCE = new URL('./engineRuns.ts', import.meta.url).href
const LOADER = new URL('../../node_modules/tsx/dist/loader.mjs', import.meta.url).href
const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
const MIB = 1024 * 1024
/** A pid no system gives. */
const GONE = 2 ** 22 + 7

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

const deps: EngineRunsDeps = {
  now: () => clock,
  sleep: async (ms) => { slept.push(ms); clock += ms; tick?.() },
  runs: async (pid) => live.has(pid),
  stat: () => { throw new Error('not asked') },
}
/** A Harness process's record: each is one of its own, on the same folder. */
const harness = (): EngineRuns => engineRuns(dataDir, (line) => { lines.push(line) }, deps)
/** The same with the real process table, at the test's time. */
const realTable = (more: Partial<EngineRunsDeps> = {}): EngineRuns =>
  engineRuns(dataDir, (line) => { lines.push(line) }, { now: deps.now, sleep: deps.sleep, ...more })
/** A command that runs until the test says it ended. */
const command = (pid = nextPid++): { pid: number } => { live.add(pid); return { pid } }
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
  id: randomUUID(), kind: 'command', engine: 'codex', words: 'plugin list', pid: 4242, start: '', by: process.pid, byStart: '',
  began: clock, until: clock + MINUTE, ...more,
})
/** That command, as an answer names it. */
const named = (row: Row, left: boolean): RunningCommand =>
  ({ engine: row.engine, words: row.words, pid: row.pid, began: row.began, left }) as RunningCommand
const starterGone = (): void => { live.delete(process.pid) }
const refused = (code: string): Error => Object.assign(new Error(code), { code })
/** The record's writes from the [from]th on find no room. */
function noRoom(from = 1): void {
  let writes = 0
  disk.before = (call, path) => {
    if (call === 'open' && path.startsWith(`${file}.`) && path.endsWith('.tmp') && ++writes >= from) throw refused('ENOSPC')
  }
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
  mkdirSync(outputFolder(id), { recursive: true, mode: 0o700 })
  const path = join(outputFolder(id), name)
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
/** A row of Windows' process table, of a process that started [ms] after the test's time. */
const row = (ms: number, pid = process.pid): ProcessRow =>
  ({ pid, parentPid: 1, executable: 'node', startMarker: `w:${BigInt(clock + ms + 11_644_473_600_000) * 10_000n}`, args: '' })
const quiet = (): void => { vi.spyOn(console, 'warn').mockImplementation(() => {}) }

beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'engine-runs-')))
  dataDir = folder('data')
  chmodSync(dataDir, 0o700)
  file = join(dataDir, 'engine-runs.json')
  lock = join(dataDir, 'engine-runs.lock')
  for (const name of ['TMPDIR', 'TEMP', 'TMP']) vi.stubEnv(name, folder('temp'))
  clock = Date.UTC(2026, 10, 30)
  slept = []
  tick = null
  live = new Set([process.pid])
  nextPid = 1000
  lines = []
})
afterEach(async () => {
  disk.before = null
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
    const meanwhile = (): void => beforeTheLock(() => { write([other]); live.add(4242) })
    const start = vi.fn(() => command())
    meanwhile()
    expect(await harness().start(ask(), start)).toEqual({ busy: named(other, false) })
    expect(start).not.toHaveBeenCalled()
    // One that may wait does, for that one too.
    rmSync(file)
    meanwhile()
    tick = () => { live.delete(4242) }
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
    live.add(4242)
    const { id } = await started()
    expect(await harness().running()).toMatchObject([{ pid: 1000 }])
    expect(await harness().look()).toBe(0)
    live.delete(4242)
    await harness().look()
    expect(record().slice(0, 3)).toEqual(unknown)
    await harness().ended(id)
    expect(record()).toEqual(unknown)
  })

  it('an entry whose id is none of the record\'s own names no folder to remove', async () => {
    const outside = folder('precious')
    write([entry({ id: '/../../precious' })])
    await harness().look()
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
    expect(await harness().start(ask({ waitMs: 15_000 }), () => command(77))).toMatchObject({ run: { pid: 77 } })
    expect(slept).toEqual([250, 250, 250])
    expect(record()).toMatchObject([{ pid: 77 }])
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
    expect(await harness().start(ask({ waitMs: 15_000 }), () => command(77))).toMatchObject({ run: { pid: 77 } })
    expect(slept).toEqual([250, 250])
  })

  it('counts what the looks took, and a clock set back does not lengthen it', async () => {
    await started({ timeMs: DAY })
    const slow = engineRuns(dataDir, undefined, { ...deps, runs: async (pid) => { clock += 2_500; return live.has(pid) } })
    expect(await slow.hold('codex', 15_000)).toHaveProperty('busy')
    expect(slept.length).toBeLessThan(10)
    slept = []
    tick = () => { clock -= 10 * MINUTE }
    expect(await harness().hold('codex', 15_000)).toHaveProperty('busy')
    expect(slept).toHaveLength(60)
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
    ['start', () => harness().start(ask({ engine: 'claude' }), () => command(77))],
    ['hold', () => harness().hold('claude', 0)],
  ])('leaves at the next call, its output folder with it (%s)', async (_, call) => {
    const { id, run } = await started()
    output(id, 'out', 1)
    live.delete(run.pid)
    await call()
    expect(record().filter((each) => each.id === id)).toEqual([])
    expect(existsSync(outputFolder(id))).toBe(false)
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
    expect(existsSync(outputFolder(id))).toBe(true)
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

  it.each<[string, () => Promise<ProcessRow[] | null>]>([
    ['it started no later than 2 s after', async () => [row(2_000)]],
    ['its start is not given', async () => [{ ...row(0), startMarker: '' }]],
    ['it is not in the table', async () => [row(0, 1)]],
    ['there is no table', async () => null],
    ['the table cannot be read', async () => { throw new Error('no table') }],
  ])('as Windows, a pid stays when %s (real)', async (_, table) => {
    const mine = entry({ pid: process.pid })
    write([mine])
    setProcessTableSource(table)
    await asWindows(async () => {
      expect(await realTable().running()).toEqual([named(mine, false)])
      await realTable().look()
    })
    expect(record()).toEqual([mine])
  })

  it.each<[string, number, () => Promise<ProcessRow[] | null>]>([
    ['that is another process by now leaves, by its row in the process table', process.pid, async () => [row(2_001)]],
    ['no process has leaves', GONE, async () => null],
  ])('as Windows, a pid %s (real)', async (_, pid, table) => {
    write([entry({ pid })])
    setProcessTableSource(table)
    await asWindows(async () => {
      expect(await realTable().running()).toEqual([])
      await realTable().look()
    })
    expect(record()).toEqual([])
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
    writeFileSync(lock, JSON.stringify({ pid: process.pid, since: clock }))
    setProcessTableSource(async () => [row(2_001)])
    expect(await asWindows(() => realTable().start(ask(), () => ({ pid: process.pid })))).toMatchObject({ id: expect.any(String) })
  })

  it('an entry with no pid counts while its starter lives, and leaves once it is gone, with no line', async () => {
    write([entry({ pid: null, by: 4242 })])
    live.add(4242)
    expect(await harness().hold('codex', 0)).toHaveProperty('busy.pid', null)
    live.delete(4242)
    expect(await harness().hold('codex', 0)).toBeNull()
    expect(record()).toEqual([])
    expect(lines).toEqual([])
  })

  it('a left command found ended is logged once', async () => {
    await started({}, 123)
    clock += 12 * MINUTE
    live.delete(123)
    await Promise.all([harness().look(), harness().look()])
    await harness().look()
    expect(lines).toEqual(['[engine] codex plugin add ended after 12 minutes · pid 123'])
  })

  it('so is one whose starter was gone, its time not up', async () => {
    await started({ engine: 'claude', words: 'plugin marketplace update' }, 123)
    starterGone()
    live.delete(123)
    await harness().look()
    expect(lines).toEqual(['[engine] claude plugin marketplace update ended after 1 minute · pid 123'])
  })
})

describe('its end, said by its starter', () => {
  it('takes its entry and its output files, and no other\'s', async () => {
    const [first, second] = [await started(), await started({ engine: 'claude' })]
    for (const { id } of [first, second]) output(id, 'out', 1)
    expect(await harness().ended(first.id)).toEqual({ emptied: false })
    expect(record()).toMatchObject([{ id: second.id }])
    expect([existsSync(outputFolder(first.id)), existsSync(outputFolder(second.id))]).toEqual([false, true])
    expect(lines).toEqual([])
    // Once more, as when another call had taken it out by then.
    expect(await harness().ended(first.id)).toEqual({ emptied: false })
  })

  it('is logged when it was left', async () => {
    const { id } = await started({}, 123)
    clock += 12 * MINUTE
    await harness().ended(id)
    await harness().look()
    expect(lines).toEqual(['[engine] codex plugin add ended after 12 minutes · pid 123'])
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
    expect(existsSync(outputFolder(id))).toBe(false)
  })

  it('after the record alone is gone makes no file, not for a moment', async () => {
    const { id } = await started()
    rmSync(file)
    const opened: string[] = []
    disk.before = (call, path) => { if (call === 'open') opened.push(path) }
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
    expect(await harness().ended(id)).toEqual({ emptied: true })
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
      return command(123)
    })
    expect(made).toEqual({ id: record()[0]!.id, began: clock, run: { pid: 123 } })
    // Its time starts once it runs.
    expect(record()).toMatchObject([{ pid: 123, began: clock, until: clock + MINUTE }])
    expect(existsSync(lock)).toBe(false)
  })

  it('that throws leaves no entry and throws on', async () => {
    const failed = new Error('no program')
    let made = ''
    await expect(harness().start(ask(), (id) => {
      output(id, 'out', 1)
      made = outputFolder(id)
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

  it('whose pid cannot be written counts while its starter lives, until its end is said', async () => {
    noRoom(2)
    const made = await started()
    expect(record()).toMatchObject([{ id: made.id, pid: null }])
    disk.before = null
    expect(await harness().hold('codex', 0)).toHaveProperty('busy')
    await harness().ended(made.id)
    expect(record()).toEqual([])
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
})

describe('what a left command wrote', () => {
  const size = (path: string): number => statSync(path).size
  const EMPTIED = '[engine] codex plugin add wrote over 16 MiB, its output was emptied · pid 123'

  it('past 16 MiB is emptied, saved first and logged once; in time it is kept', async () => {
    const { id } = await started({}, 123)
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
    const { id } = await started({}, 123)
    const over = output(id, 'out', 16 * MIB + 1)
    starterGone()
    expect(await harness().hold('codex', 0)).toHaveProperty('busy')
    expect(size(over)).toBe(0)
    expect(lines).toEqual([EMPTIED])
  })

  it.skipIf(onWindows)('a link at its path is not followed', async () => {
    const [first, second] = [await started(), await started({ engine: 'claude' })]
    mkdirSync(outputFolder(first.id))
    const [target, elsewhere] = [at('target'), folder('elsewhere')]
    for (const path of [target, join(elsewhere, 'out')]) { writeFileSync(path, ''); truncateSync(path, 16 * MIB + 1) }
    symlinkSync(target, join(outputFolder(first.id), 'out'))
    symlinkSync(elsewhere, outputFolder(second.id))
    clock += MINUTE
    expect(await harness().look()).toBe(2)
    expect([size(target), size(join(elsewhere, 'out'))]).toEqual([16 * MIB + 1, 16 * MIB + 1])
    expect(lines).toEqual([])
    // Nor when they go.
    for (const { id } of [first, second]) await harness().ended(id)
    expect([size(target), size(join(elsewhere, 'out'))]).toEqual([16 * MIB + 1, 16 * MIB + 1])
  })

  it('is kept when that cannot be saved', async () => {
    const { id } = await started()
    const over = output(id, 'out', 16 * MIB + 1)
    clock += MINUTE
    noRoom()
    await expect(harness().look()).rejects.toMatchObject({ code: 'ENOSPC' })
    expect(size(over)).toBe(16 * MIB + 1)
  })

  it('its starter hears it was emptied, though another call found it ended first', async () => {
    const { id } = await started({}, 123)
    output(id, 'out', 16 * MIB + 1)
    clock += MINUTE
    await harness().look()
    live.delete(123)
    expect(await harness().look()).toBe(0)
    expect(await harness().hold('codex', 0)).toBeNull()
    expect(await harness().running()).toEqual([])
    const next = await started()
    expect(await harness().ended(id)).toEqual({ emptied: true })
    expect(record()).toMatchObject([{ id: next.id }])
    expect(lines).toEqual([EMPTIED, '[engine] codex plugin add ended after 1 minute · pid 123'])
  })

  it('its starter has heard it, though its entry could not be taken out then', async () => {
    const { id } = await started()
    output(id, 'out', 16 * MIB + 1)
    clock += MINUTE
    await harness().look()
    noRoom()
    expect(await harness().ended(id)).toEqual({ emptied: true })
    disk.before = null
    expect(await harness().look()).toBe(0)
    expect(record()).toEqual([])
  })

  it('with its starter gone nobody is to hear it', async () => {
    const { id } = await started({}, 123)
    output(id, 'out', 16 * MIB + 1)
    starterGone()
    await harness().look()
    live.delete(123)
    await harness().look()
    expect(record()).toEqual([])
    expect(existsSync(outputFolder(id))).toBe(false)
  })
})

describe('what runs', () => {
  it('is listed oldest first, each engine\'s or both\'s, without what ended', async () => {
    const young = entry({ pid: 2, engine: 'claude', began: clock - MINUTE, until: clock })
    const old = entry({ pid: 1, began: clock - DAY, until: clock - DAY + MINUTE })
    const ended = entry({ pid: 3 })
    write([young, ended, old])
    live = new Set([process.pid, 1, 2])
    expect(await harness().running()).toEqual([named(old, true), named(young, true)])
    expect(await harness().running('claude')).toEqual([named(young, true)])
    expect(await harness().running('codex')).toEqual([named(old, true)])
    expect(record()).toEqual([young, ended, old])
    clock -= 1
    expect(await harness().running('claude')).toEqual([named(young, false)])
  })

  it('is none when the record is not there or cannot be read, which nothing is done about', async () => {
    expect(await harness().running()).toEqual([])
    expect(readdirSync(dataDir)).toEqual([])
    writeFileSync(file, 'not JSON')
    expect(await harness().running()).toEqual([])
    expect(readdirSync(dataDir)).toEqual(['engine-runs.json'])
    expect(readFileSync(file, 'utf8')).toBe('not JSON')
  })
})

describe('the file', () => {
  it('is 0600 and holds no path, argument or output', async () => {
    const { id } = await started({}, 123)
    writeFileSync(output(id, 'out', 0), 'what it said')
    await harness().look()
    const text = readFileSync(file, 'utf8')
    expect(JSON.parse(text)).toEqual([{
      id: expect.stringMatching(/^[0-9a-f-]{36}$/), kind: 'command', engine: 'codex', words: 'plugin add',
      pid: 123, start: expect.any(String), by: process.pid, byStart: onWindows ? '' : expect.stringMatching(/./), began: clock, until: clock + MINUTE,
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

/**
 * One command of an engine, run to its own end and answered. The engine is a fake (testing/fakeEngineProgram.ts) or a
 * process there is none of, in a throwaway folder; it is started by this spec's own stand-in, in a session of its own.
 * The record of what runs (engineRuns.ts) is the real one. The real start has specs of its own, on real processes.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import {
  closeSync, existsSync, fstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, realpathSync, rmSync, rmdirSync, statSync,
  truncateSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import { recordRunning } from '../testing/engineRunRecord.js'
import { fakeEngineProgram, type FakeEngineProgram } from '../testing/fakeEngineProgram.js'
import { fakePid } from '../testing/fakePid.js'
import { alive } from '../testing/spawnedRuns.js'
import { engineRunner, heldAs, notOver, watchLeftCommands, type EngineRun, type EngineRunnerOptions, type StartEngine } from './engineCommand.js'
import { engineRuns, outputFolder, type EngineRuns, type RunningCommand } from './engineRuns.js'
import { setProcessTableSource } from './processTable.js'
import { WindowsProgramRefused } from './windows/program.js'

const disk = vi.hoisted(() => ({
  before: null as ((call: 'open' | 'read' | 'folder', path: string) => void) | null,
  opened: null as ((path: string, fd: number) => void) | null,
  /** How much of what a read read it says. */
  got: null as ((bytes: number) => number) | null,
}))
vi.mock('node:fs', async (original) => {
  const actual = await original<typeof import('node:fs')>()
  return { ...actual,
    openSync: (...args: Parameters<typeof actual.openSync>) => {
      disk.before?.('open', String(args[0]))
      const fd = actual.openSync(...args)
      disk.opened?.(String(args[0]), fd)
      return fd
    },
    readSync: (...args: Parameters<typeof actual.readSync>) => {
      disk.before?.('read', '')
      const bytes = actual.readSync(...args)
      return disk.got?.(bytes) ?? bytes
    },
    mkdirSync: (...args: Parameters<typeof actual.mkdirSync>) => { disk.before?.('folder', String(args[0])); return actual.mkdirSync(...args) },
  }
})
// The record's own write opens its temporary file so.
vi.mock('node:fs/promises', async (original) => {
  const actual = await original<typeof import('node:fs/promises')>()
  return { ...actual, open: async (...args: Parameters<typeof actual.open>) => { disk.before?.('open', String(args[0])); return actual.open(...args) } }
})

const onWindows = process.platform === 'win32'
const SOURCE = new URL('./engineCommand.ts', import.meta.url).href
const LOADER = new URL('../../node_modules/tsx/dist/loader.mjs', import.meta.url).href
const MINUTE = 60_000
const MIB = 1024 * 1024
/** Over what an output file of a left command may hold. */
const TOO_MUCH = 16 * MIB + 1
/** What a fake that waits writes to each output once it is let go. */
const MUCH = 512 * 1024
const LIMIT_MS = 300
const NONE = { code: null, stdout: '', stderr: '' }

let dir = ''
let dataDir = ''
/** The data folder's, of the commands' output. */
let outputFolders = ''
/** What a runner of the test's starts. */
let bin = ''
let lines: string[] = []
let starts: Array<Parameters<StartEngine>[0]> = []
/** Each file a start was given, and what it and the folders it is in were then. */
let given: Array<{ fd: number; ino: number; mode: number; folders: number[] }> = []
let toEnd: Array<() => unknown> = []
const at = (name: string): string => join(dir, name)
const log = (line: string): void => { lines.push(line) }
const folder = (name: string): string => { mkdirSync(at(name), { recursive: true }); return at(name) }
const record = (): Array<Record<string, unknown> & { id: string; began: number }> => JSON.parse(readFileSync(join(dataDir, 'engine-runs.json'), 'utf8'))
/** Nothing is left of a command: no entry, no file, none of this process's still open. */
function nothingLeft(): void {
  expect(record()).toEqual([])
  expect(existsSync(outputFolders)).toBe(false)
  expect(stillOpen()).toEqual([])
}
/** [code], as the disk refuses a call with it. */
const refused = (code: string): Error => Object.assign(new Error(code), { code })
/** From now on there is no room for the record, but for its first [more] writes. */
function noRoom(more = 0): void {
  disk.before = (call, path) => {
    if (call === 'open' && path.startsWith(join(dataDir, 'engine-runs.json.')) && --more < 0) throw refused('ENOSPC')
  }
}
/** The files a start was given that this process still has open. */
const stillOpen = (): unknown[] => given.filter(({ fd, ino }) => { try { return fstatSync(fd).ino === ino } catch { return false } })
/** No timer of vitest's: those are the test's to turn while it has taken them. */
async function soon(look: () => boolean): Promise<void> {
  for (const giveUp = Date.now() + 20_000; !look();) {
    if (Date.now() > giveUp) throw new Error(`not in time: ${look}`)
    await sleep(5)
  }
}
/** Once what was about to be done, by a call that is over, is done. */
const settled = (): Promise<void> => new Promise((done) => { setImmediate(() => setImmediate(done)) })

function note(options: Parameters<StartEngine>[0]): void {
  starts.push(options)
  const own = record().find(({ pid }) => pid === null)!
  const folders = [outputFolders, outputFolder(dataDir, own.id)].map((path) => statSync(path).mode & 0o777)
  for (const fd of [options.stdout, options.stderr]) opened(Number(fd), folders)
}
function opened(fd: number, folders: number[]): void {
  const { ino, mode } = fstatSync(fd)
  given.push({ fd, ino, mode: mode & 0o777, folders })
}
/** A real process in a session of its own, which does not hold this one. */
const start: StartEngine = (options) => {
  note(options)
  const { file, args, env, cwd, stdin, stdout, stderr } = options
  const child = spawn(file, args, { env, cwd, detached: true, stdio: [stdin, stdout, stderr] })
  const ended = new Promise<number | null>((done) => { child.once('error', () => done(null)).once('exit', done) })
  child.unref()
  return { child, pid: child.pid ?? null, ended }
}
/** A command there is no process of: it runs until [end]. */
function command(pid: number | null = process.pid): { start: StartEngine; end(code: number | null): void } {
  let end!: (code: number | null) => void
  const ended = new Promise<number | null>((done) => { end = done })
  return { end, start: (options) => { note(options); return { child: {} as ChildProcess, pid, ended } } }
}
const runner = (more: Partial<EngineRunnerOptions> = {}, deps: Partial<Parameters<typeof engineRunner>[1]> = {}): EngineRun =>
  engineRunner({ engine: 'codex', bin, maxBytes: MIB, dataDir, log, ...more }, { start, ...deps })
/** The paths of [id]'s output files. */
const outputs = (id: string): string[] => readdirSync(outputFolder(dataDir, id)).map((name) => join(outputFolder(dataDir, id), name))
const sizes = (id: string): number[] => outputs(id).map((path) => statSync(path).size)
/** As if the command had written it. */
const flood = (id: string): void => { for (const path of outputs(id)) truncateSync(path, TOO_MUCH) }

beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'engine-command-')))
  dataDir = folder('data')
  outputFolders = join(dataDir, 'engine-output')
  lines = []
  starts = []
  given = []
  toEnd = []
  bin = at('not-there')
  // On Windows each start reads the process table, under a timer: the system's own would be counted with a case's timers.
  setProcessTableSource(async () => null)
})
afterEach(async () => {
  setProcessTableSource(null)
  disk.before = null
  disk.opened = null
  disk.got = null
  vi.useRealTimers()
  for (const end of toEnd.splice(0)) await end()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

/** A fake in a folder of its own, gone by the test's end. */
function engine(name: string): FakeEngineProgram {
  const made = fakeEngineProgram(folder(name))
  toEnd.push(() => made.cleanup())
  return made
}

// The stand-in starts what a system starts by itself: no npm shim.
describe.skipIf(onWindows)('a command', () => {
  let fake: FakeEngineProgram
  beforeEach(() => {
    fake = engine('codex')
    bin = fake.bin
  })

  it('that ends in time answers its code, its stdout and its stderr, and nothing is left of it', async () => {
    const args = ['plugin', 'add', 'harness-device@openharness', 'a "b" \\', '', '--', '-e']
    const answer = await runner({ env: { ...process.env, VARIABLE: 'the caller\'s' }, cwd: folder('elsewhere') })(args, 20_000)
    expect(answer).toEqual({ code: 3, stdout: expect.any(String), stderr: 'warned\n' })
    const output = { file: true, mode: 0o600 }
    expect(JSON.parse(answer.stdout)).toEqual({ args, cwd: at('elsewhere'), variable: 'the caller\'s', outputs: [output, output] })
    expect(given).toMatchObject(Array(2).fill({ mode: 0o600, folders: [0o700, 0o700] }))
    nothingLeft()
    expect(lines).toEqual([])
  })

  it('runs whatever the temporary folder is', async () => {
    for (const name of ['TMPDIR', 'TEMP', 'TMP']) vi.stubEnv(name, at('nowhere'))
    expect(await runner()(['plugin', 'list'], 20_000)).toMatchObject({ code: 3 })
    nothingLeft()
  })

  it('has its stdin at its end from the start', async () => {
    const { stdout, ...answer } = await runner()(['stdin'], 20_000)
    expect(JSON.parse(stdout)).toEqual({ stdin: '' })
    expect(answer).toEqual({ code: 3, stderr: 'warned\n' })
  })

  it.each([['stdout', 1], ['stderr', 2]] as const)('whose output is over its bound has no code, and its end is its own (%s)', async (name, fd) => {
    const run = runner({ maxBytes: 100_000 })
    expect(await run(['flood', '100000', String(fd)], 20_000)).toEqual({ ...NONE, code: 0, [name]: 'x'.repeat(100_000) })
    expect(await run(['flood', String(MIB), String(fd)], 20_000)).toEqual({ ...NONE, [name]: 'x'.repeat(100_000) })
    expect(await fake.ended()).toBe('wrote it all')
    expect(fake.signals()).toBeNull()
    nothingLeft()
  })

  it('whose output cannot be read has no code, and nothing is left of it', async () => {
    const run = runner()
    disk.before = (call) => { if (call === 'read') throw refused('EIO') }
    expect(await run(['plugin', 'list'], 20_000)).toEqual(NONE)
    disk.before = null
    nothingLeft()
  })

  it('whose output was read short has no code', async () => {
    disk.got = (bytes) => bytes - 1
    expect(await runner()(['plugin', 'list'], 20_000)).toMatchObject({ code: null, stderr: 'warned' })
    nothingLeft()
  })

  // This process is held up, as under a heavy load: by the time it looks, the command has ended and its time is up.
  it('that ended in time is answered, though its end is heard after its time', async () => {
    const answer = runner()(['plugin', 'add', 'wait'], 1_500)
    const pid = await fake.pid()
    await soon(() => record()[0]?.pid !== null)
    await settled()
    fake.go()
    const cell = new Int32Array(new SharedArrayBuffer(4))
    // It waits to be reaped: that is this process's to do, once it looks.
    const hasEnded = (): boolean => /^(Z|$)/.test(spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' }).stdout.trim())
    const [timeIsUp, giveUp] = [Date.now() + 1_500, Date.now() + 20_000]
    while (Date.now() <= timeIsUp || (!hasEnded() && Date.now() < giveUp)) Atomics.wait(cell, 0, 0, 20)
    expect(await answer).toEqual({ code: 0, stdout: 'x'.repeat(MUCH), stderr: 'x'.repeat(MUCH) })
    nothingLeft()
  })

  it('past its time is left: its engine is busy at once in any home, the other\'s runs, and it ends by itself', async () => {
    const claude = engine('claude')
    const slept: number[] = []
    const runs = engineRuns(dataDir, log, { sleep: async (ms) => { slept.push(ms) } })
    const answer = await runner({}, { runs })(['plugin', 'add', 'wait'], LIMIT_MS)
    const pid = await fake.pid()
    const running: RunningCommand = { engine: 'codex', words: 'plugin add', pid, began: record()[0]!.began, left: true }
    expect(answer).toEqual({ ...NONE, timedOut: true, running })
    expect(stillOpen()).toEqual([])
    expect(await runner({ env: { ...process.env, CODEX_HOME: folder('home') } }, { runs })(['plugin', 'list'], 20_000)).toEqual({ ...NONE, busy: true, running })
    expect(slept).toEqual([])
    expect(await runner({ engine: 'claude', bin: claude.bin }, { runs })(['plugin', 'list'], 20_000)).toMatchObject({ code: 3 })
    expect(starts).toHaveLength(2)
    fake.go()
    expect(await fake.ended()).toBe('wrote it all')
    // Said last, and not in a later case.
    await soon(() => lines.at(-1) === `[engine] codex plugin add ended after 1 minute · pid ${pid}`)
    nothingLeft()
    expect(fake.signals()).toBeNull()
  })

  // Nothing but its own timers could hold it: the minute's look, and the command.
  it('goes on when the process that left it has ended, which writes nothing of it with no log', async () => {
    const script = `
      import { spawn } from 'node:child_process'
      const { engineRunner } = await import(${JSON.stringify(SOURCE)})
      const start = ({ file, args, env, cwd, stdin, stdout, stderr }) => {
        const child = spawn(file, args, { env, cwd, detached: true, stdio: [stdin, stdout, stderr] })
        const ended = new Promise((done) => child.once('exit', done))
        child.unref()
        return { child, pid: child.pid, ended }
      }
      const answer = await engineRunner({ engine: 'codex', bin: ${JSON.stringify(bin)}, maxBytes: 1000 }, { start })(['plugin', 'add', 'wait'], ${LIMIT_MS})
      process.stdout.write(JSON.stringify(answer))
      process.exitCode = 7
    `
    // Where its record is, it is told by its environment alone.
    const child = spawn(process.execPath, ['--import', LOADER, '--input-type=module', '-e', script],
      { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ADAPTER_DATA_DIR: dataDir } })
    toEnd.push(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL') })
    let [said, warned] = ['', '']
    child.stdout.setEncoding('utf8').on('data', (text: string) => { said += text })
    child.stderr.setEncoding('utf8').on('data', (text: string) => { warned += text })
    expect(await new Promise((done) => { child.once('close', done) })).toBe(7)
    expect(warned).toBe('')
    const pid = await fake.pid()
    const running = { engine: 'codex', words: 'plugin add', pid, began: expect.any(Number), left: true }
    expect(JSON.parse(said)).toEqual({ ...NONE, timedOut: true, running })
    expect(await engineRuns(dataDir).running()).toEqual([running])
    fake.go()
    expect(await fake.ended()).toBe('wrote it all')
    await soon(() => !alive(pid))
    expect(fake.signals()).toBeNull()
    expect(await engineRuns(dataDir).look()).toBe(0)
    nothingLeft()
  })

  it('whose output another process emptied while this computer slept has no code, though it ended before its timer', async () => {
    const answer = runner()(['plugin', 'add', 'wait', '1000'], MINUTE)
    await fake.pid()
    const { id } = record()[0]!
    await soon(() => sizes(id).includes(1000))
    flood(id)
    const other = engineRuns(dataDir, () => {}, { now: () => Date.now() + 2 * MINUTE })
    expect(await other.look()).toBe(1)
    expect(sizes(id)).toEqual([0, 0])
    fake.go()
    // It had written before: it writes on at the new end.
    expect(await answer).toEqual({ code: null, stdout: 'x'.repeat(MUCH), stderr: 'x'.repeat(MUCH) })
    nothingLeft()
    expect(lines).toEqual([])
  })
})

it('a command is started with what its caller said', async () => {
  const cmd = command()
  cmd.end(0)
  const env = { VARIABLE: 'alone' }
  await runner({ env, cwd: dir, platform: 'win32' }, { start: cmd.start })(['plugin', 'list'], MINUTE)
  await runner({}, { start: cmd.start })(['plugin', 'list'], MINUTE)
  const files = { stdin: 'ignore', stdout: expect.any(Number), stderr: expect.any(Number) }
  expect(starts).toEqual([
    { file: bin, args: ['plugin', 'list'], env, cwd: dir, platform: 'win32', ...files },
    { file: bin, args: ['plugin', 'list'], ...files },
  ])
})

describe('what is not started, or gives no answer', () => {
  let slept: number[] = []
  let clock = 0
  let runs: EngineRuns
  const begin = vi.fn(command().start)
  beforeEach(() => {
    slept = []
    clock = Date.now()
    runs = engineRuns(dataDir, log, {
      now: () => clock, sleep: async (ms) => { slept.push(ms); clock += ms },
      runs: async (pid) => pid === process.pid, exists: (pid) => pid === process.pid,
    })
    begin.mockClear()
  })
  const run = (): EngineRun => runner({}, { start: begin, runs })
  const total = (): number => slept.reduce((sum, ms) => sum + ms, 0)

  it('a call beside a command of its engine in time is busy, with its words, pid and start, once it has waited 15 s', async () => {
    recordRunning(dataDir, { engine: 'codex', words: 'plugin list', inTime: true })
    const running = { engine: 'codex', words: 'plugin list', pid: process.pid, began: record()[0]!.began, left: false }
    expect(await run()(['plugin', 'add'], MINUTE)).toEqual({ ...NONE, busy: true, running })
    expect(total()).toBe(15_000)
    slept = []
    expect(await run().hold!()).toEqual({ busy: running })
    expect(total()).toBe(15_000)
    expect(begin).not.toHaveBeenCalled()
  })

  it('a call told to wait 0 never sleeps', async () => {
    recordRunning(dataDir, { engine: 'codex', words: 'plugin list', inTime: true })
    expect(await run()(['--version'], MINUTE, 0)).toMatchObject({ busy: true, running: { words: 'plugin list' } })
    expect(await run().hold!(0)).toMatchObject({ busy: { words: 'plugin list' } })
    expect(slept).toEqual([])
    expect(begin).not.toHaveBeenCalled()
  })

  it('a turn that is asked for and free is null', async () => {
    recordRunning(dataDir, { engine: 'claude', words: 'plugin list' })
    expect(await run().hold!()).toBeNull()
    expect(begin).not.toHaveBeenCalled()
  })

  it('a call that cannot be recorded is that, with the error\'s code', async () => {
    rmSync(dataDir, { recursive: true })
    writeFileSync(dataDir, '')
    expect(await run()(['plugin', 'add'], MINUTE)).toEqual({ ...NONE, unrecorded: 'EEXIST' })
    expect(begin).not.toHaveBeenCalled()
  })

  it('so is one whose output files cannot be made', async () => {
    disk.before = (call, path) => { if (call === 'folder' && path === outputFolders) throw refused('EACCES') }
    expect(await run()(['plugin', 'add'], MINUTE)).toEqual({ ...NONE, unrecorded: 'EACCES' })
    expect(begin).not.toHaveBeenCalled()
    nothingLeft()
  })

  it('one whose data folder goes as it starts makes nothing again', async () => {
    const gone: EngineRuns = { ...runs, start: async (_, start) => { rmSync(dataDir, { recursive: true }); return { id: 'x', began: 0, run: start('x') } } }
    expect(await runner({}, { start: begin, runs: gone })(['plugin', 'add'], MINUTE)).toEqual({ ...NONE, unrecorded: 'ENOENT' })
    expect(begin).not.toHaveBeenCalled()
    expect(existsSync(dataDir)).toBe(false)
  })

  it('another call takes the folder of them all away, empty, as this one\'s is made: it is made again', async () => {
    let times = 0
    disk.before = (call, path) => { if (call === 'folder' && path.startsWith(join(outputFolders, 'x').slice(0, -1)) && ++times < 3) rmdirSync(outputFolders) }
    const cmd = command()
    cmd.end(0)
    expect(await runner({}, { start: cmd.start, runs })(['plugin', 'add'], MINUTE)).toEqual({ ...NONE, code: 0 })
    expect(times).toBe(3)
    nothingLeft()
  })

  // macOS answers a folder made in one that is being removed with EINVAL, not ENOENT: another engine's end took it (#5785).
  it('the folder of them all being taken away as this one\'s is made, which macOS answers with EINVAL: it is made again', async () => {
    let times = 0
    disk.before = (call, path) => { if (call === 'folder' && path.startsWith(join(outputFolders, 'x').slice(0, -1)) && ++times < 3) throw refused('EINVAL') }
    const cmd = command()
    cmd.end(0)
    expect(await runner({}, { start: cmd.start, runs })(['plugin', 'add'], MINUTE)).toEqual({ ...NONE, code: 0 })
    expect(times).toBe(3)
    nothingLeft()
  })

  it('so is one whose second output file cannot, and the first is not kept', async () => {
    disk.before = (call, path) => { if (call === 'open' && path.startsWith(outputFolders) && given.length > 0) throw refused('EMFILE') }
    disk.opened = (path, fd) => { if (path.startsWith(outputFolders)) opened(fd, []) }
    expect(await run()(['plugin', 'add'], MINUTE)).toEqual({ ...NONE, unrecorded: 'EMFILE' })
    expect(given).toHaveLength(1)
    expect(begin).not.toHaveBeenCalled()
    nothingLeft()
  })

  it.each<[string, object, () => never]>([
    ['Harness does not start on Windows is refused', { ...NONE, refused: true }, () => { throw new WindowsProgramRefused('C:\\x\\codex.cmd') }],
    ['is not there is no answer', NONE, () => { throw Object.assign(new Error('spawn codex ENOENT'), { code: 'ENOENT' }) }],
  ])('a program that %s', async (_, answer, fails) => {
    const start: StartEngine = (options) => { note(options); return fails() }
    expect(await runner({}, { start, runs })(['plugin', 'add'], MINUTE)).toEqual(answer)
    nothingLeft()
  })

  it.each<[string, number | null]>([['could not start', null], ['a signal from elsewhere ended', process.pid]])('one that %s is no answer', async (_, pid) => {
    const cmd = command(pid)
    cmd.end(null)
    expect(await runner({}, { start: cmd.start, runs })(['plugin', 'add'], MINUTE)).toEqual(NONE)
    nothingLeft()
  })
})

// setTimeout alone is the test's to turn: the record's reads, writes and lock take their own time.
describe('its time', () => {
  // Pids no system gives: the starter is this worker, whose own pid can be any small one.
  const PID = fakePid(123)
  let clock = 0
  let live = new Set<number>()
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    clock = Date.now()
    live = new Set([process.pid, PID])
  })
  const pass = (ms: number): void => { clock += ms; vi.advanceTimersByTime(ms) }
  const timers = (count: number): Promise<void> => soon(() => vi.getTimerCount() === count)
  const own = (): EngineRuns => engineRuns(dataDir, log, { now: () => clock, runs: async (pid) => live.has(pid), exists: (pid) => live.has(pid) })
  /** Once each look there was is over, and what it was for is done. */
  async function looked(look: { mock: { results: Array<{ value: unknown }> } }): Promise<void> {
    await Promise.allSettled(look.mock.results.map(({ value }) => value))
    await settled()
  }

  it('starts once it runs, not while it waits for its turn', async () => {
    const undo = recordRunning(dataDir, { engine: 'codex', words: 'plugin list', inTime: true })
    const runs = engineRuns(dataDir, log, { sleep: async () => { vi.advanceTimersByTime(10 * MINUTE); undo() } })
    const cmd = command()
    const answer = runner({}, { start: cmd.start, runs })(['plugin', 'add'], MINUTE)
    await timers(1)
    vi.advanceTimersByTime(MINUTE - 1)
    await settled()
    cmd.end(0)
    expect(await answer).toEqual({ ...NONE, code: 0 })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('up, it is logged, and what it writes past 16 MiB is emptied then and each minute, until none is left', async () => {
    const runs = own()
    const look = vi.spyOn(runs, 'look')
    const cmd = command(PID)
    const answer = runner({}, { start: cmd.start, runs })(['plugin', 'add', 'harness-device@openharness'], MINUTE)
    await timers(1)
    const { id, began } = record()[0]!
    flood(id)
    pass(MINUTE)
    expect(await answer).toEqual({ ...NONE, timedOut: true, running: { engine: 'codex', words: 'plugin add', pid: PID, began, left: true } })
    await looked(look)
    expect(sizes(id)).toEqual([0, 0])
    expect(lines).toEqual([
      `[engine] codex plugin add left running after 60 s · pid ${PID}`,
      `[engine] codex plugin add wrote over 16 MiB, its output was emptied · pid ${PID}`,
    ])
    flood(id)
    pass(MINUTE - 1)
    await settled()
    expect(look).toHaveBeenCalledTimes(1)
    pass(1)
    await timers(1)
    expect(sizes(id)).toEqual([0, 0])
    expect(look).toHaveBeenCalledTimes(2)
    cmd.end(0)
    // Said last, once its files and its entry have gone.
    await soon(() => lines.at(-1) === `[engine] codex plugin add ended after 2 minutes · pid ${PID}`)
    nothingLeft()
    pass(MINUTE)
    await looked(look)
    expect(look).toHaveBeenCalledTimes(3)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('up, with the record not to be read, it is left, and looked at again', async () => {
    const runs = own()
    const look = vi.spyOn(runs, 'look').mockRejectedValueOnce(refused('EACCES'))
    const answer = runner({}, { start: command(PID).start, runs })(['plugin', 'add'], MINUTE)
    await timers(1)
    flood(record()[0]!.id)
    pass(MINUTE)
    expect(await answer).toMatchObject({ timedOut: true, running: { pid: PID } })
    await looked(look)
    expect(sizes(record()[0]!.id)).toEqual([TOO_MUCH, TOO_MUCH])
    pass(MINUTE)
    await timers(1)
    expect(sizes(record()[0]!.id)).toEqual([0, 0])
    expect(look).toHaveBeenCalledTimes(2)
  })

  it('up, with its pid not written before, it is written by the look at the leaving', async () => {
    const runs = own()
    const look = vi.spyOn(runs, 'look')
    noRoom(1)
    const answer = runner({}, { start: command(PID).start, runs })(['plugin', 'add'], MINUTE)
    await timers(1)
    expect(record()).toMatchObject([{ pid: null }])
    disk.before = null
    pass(MINUTE)
    expect(await answer).toMatchObject({ timedOut: true })
    await looked(look)
    expect(record()).toMatchObject([{ pid: PID }])
  })

  it('up, with the clock set back beneath it, it is looked at again: the record cannot say that it is left', async () => {
    const runs = own()
    const look = vi.spyOn(runs, 'look')
    const answer = runner({}, { start: command(PID).start, runs })(['plugin', 'add'], MINUTE)
    await timers(1)
    flood(record()[0]!.id)
    clock -= MINUTE / 2
    pass(MINUTE)
    expect(await answer).toMatchObject({ timedOut: true })
    await looked(look)
    expect(await look.mock.results[0]!.value).toBe(0)
    expect(sizes(record()[0]!.id)).toEqual([TOO_MUCH, TOO_MUCH])
    expect(vi.getTimerCount()).toBe(1)
    pass(MINUTE)
    await timers(1)
    expect(sizes(record()[0]!.id)).toEqual([0, 0])
  })

  describe('over or never begun, on a full disk: its entry, which another process reads as a command that runs, goes at a later look', () => {
    /** A minute on, the disk full, and then a minute with room. */
    async function goesLater(look: Parameters<typeof looked>[0]): Promise<void> {
      expect(record()).toHaveLength(1)
      expect(vi.getTimerCount()).toBe(1)
      pass(MINUTE)
      await timers(1)
      expect(record()).toHaveLength(1)
      disk.before = null
      pass(MINUTE)
      await looked(look)
      expect(record()).toEqual([])
      expect(vi.getTimerCount()).toBe(0)
    }

    it('its output files could not be made', async () => {
      const runs = own()
      const look = vi.spyOn(runs, 'look')
      noRoom(1)
      const save = disk.before!
      disk.before = (call, path) => {
        if (call === 'folder' && path === outputFolders) throw refused('ENOSPC')
        save(call, path)
      }
      expect(await runner({}, { runs })(['plugin', 'add'], MINUTE)).toEqual({ ...NONE, unrecorded: 'ENOSPC' })
      await goesLater(look)
    })

    it('its program is not there', async () => {
      const runs = own()
      const look = vi.spyOn(runs, 'look')
      noRoom(1)
      expect(await runner({}, { runs, start: () => { throw refused('ENOENT') } })(['plugin', 'add'], MINUTE)).toEqual(NONE)
      await goesLater(look)
    })

    it('it ended in time', async () => {
      const runs = own()
      const look = vi.spyOn(runs, 'look')
      const cmd = command(PID)
      const answer = runner({}, { start: cmd.start, runs })(['plugin', 'add'], MINUTE)
      await timers(1)
      noRoom()
      cmd.end(0)
      expect(await answer).toEqual({ ...NONE, code: 0 })
      await goesLater(look)
    })

    it('it ended, left', async () => {
      const runs = own()
      const look = vi.spyOn(runs, 'look')
      const cmd = command(PID)
      const answer = runner({}, { start: cmd.start, runs })(['plugin', 'add'], MINUTE)
      await timers(1)
      pass(MINUTE)
      await answer
      await looked(look)
      noRoom()
      const ended = vi.spyOn(runs, 'ended')
      cmd.end(0)
      await soon(() => ended.mock.results.length === 1)
      await looked(ended)
      await goesLater(look)
    })

    it('and with room nothing is looked at later', async () => {
      const runs = own()
      expect(await runner({}, { runs, start: () => { throw refused('ENOENT') } })(['plugin', 'add'], MINUTE)).toEqual(NONE)
      nothingLeft()
      expect(vi.getTimerCount()).toBe(0)
    })
  })

  it('of both engines\' commands up, there is one look a minute', async () => {
    const runs = own()
    const look = vi.spyOn(runs, 'look')
    live.add(fakePid(124))
    const answers = [
      runner({}, { start: command(PID).start, runs })(['plugin', 'add'], MINUTE),
      runner({ engine: 'claude' }, { start: command(fakePid(124)).start, runs })(['plugin', 'list'], 2 * MINUTE),
    ]
    await timers(2)
    pass(MINUTE)
    expect(await answers[0]).toMatchObject({ timedOut: true, running: { engine: 'codex' } })
    await timers(2)
    pass(MINUTE)
    expect(await answers[1]).toMatchObject({ timedOut: true, running: { engine: 'claude' } })
    await Promise.all(look.mock.results.map(({ value }) => value as Promise<number>))
    await settled()
    expect(vi.getTimerCount()).toBe(1)
  })
})

describe('watchLeftCommands', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) })
  const timers = (count: number): Promise<void> => soon(() => vi.getTimerCount() === count)
  /** An output file of [id]'s, too large. */
  function output(id: string): string {
    const path = join(outputFolder(dataDir, id), 'stdout')
    mkdirSync(outputFolder(dataDir, id), { recursive: true })
    writeFileSync(path, '')
    truncateSync(path, TOO_MUCH)
    return path
  }

  it('with none left looks once, and makes nothing', async () => {
    await watchLeftCommands(dataDir, log)
    expect(vi.getTimerCount()).toBe(0)
    recordRunning(dataDir, { engine: 'codex', words: 'plugin add', inTime: true })
    await watchLeftCommands(dataDir, log)
    expect(vi.getTimerCount()).toBe(0)
    expect(lines).toEqual([])
  })

  it.skipIf(onWindows)('with one left looks each minute until it has ended, however often it was asked to', async () => {
    const fake = engine('codex')
    const nowhere = openSync('/dev/null', 'a')
    const made = await engineRuns(dataDir).start({ engine: 'codex', words: 'plugin add', timeMs: 0, waitMs: 0 }, (id) => {
      mkdirSync(outputFolder(dataDir, id), { recursive: true })
      return start({ file: fake.bin, args: ['wait'], stdin: 'ignore', stdout: nowhere, stderr: nowhere })
    })
    closeSync(nowhere)
    if (!('id' in made)) throw new Error('not started')
    await fake.pid()
    for (let i = 0; i < 2; i++) {
      await watchLeftCommands(dataDir, log)
      expect(vi.getTimerCount()).toBe(1)
    }
    const path = output(made.id)
    vi.advanceTimersByTime(MINUTE)
    await timers(1)
    expect(statSync(path).size).toBe(0)
    fake.go()
    await made.run.ended
    await engineRuns(dataDir).ended(made.id)
    vi.advanceTimersByTime(MINUTE)
    await settled()
    expect(vi.getTimerCount()).toBe(0)
    expect(lines).toEqual([expect.stringMatching(/^\[engine\] codex plugin add wrote over 16 MiB, /)])
    expect(fake.signals()).toBeNull()
  })

  describe('with the record not to be read', () => {
    /** The record as it is not to be read: put back by what this answers. */
    function unreadable(): () => void {
      const file = join(dataDir, 'engine-runs.json')
      const whole = readFileSync(file)
      rmSync(file)
      mkdirSync(file)
      return () => { rmSync(file, { recursive: true }); writeFileSync(file, whole) }
    }
    /** The waits that block this process, which last no time. */
    let blocked: MockInstance<typeof Atomics.wait>
    beforeEach(() => {
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      blocked = vi.spyOn(Atomics, 'wait').mockReturnValue('timed-out')
      recordRunning(dataDir, { engine: 'codex', words: 'plugin add' })
    })

    it('looks once, and does not fail: nothing says there is one left. Asked to again, it does not block this process again', async () => {
      unreadable()
      for (const times of [1, 0, 0]) {
        blocked.mockClear()
        await watchLeftCommands(dataDir, log)
        expect(vi.getTimerCount()).toBe(0)
        expect(blocked.mock.calls.length > 0).toBe(times > 0)
      }
    })

    it('goes on looking for one it has seen left, and blocks this process for it once alone', async () => {
      const path = output(record()[0]!.id)
      await watchLeftCommands(dataDir, log)
      expect(vi.getTimerCount()).toBe(1)
      truncateSync(path, TOO_MUCH)
      const readable = unreadable()
      for (const times of [1, 0, 0]) {
        blocked.mockClear()
        vi.advanceTimersByTime(MINUTE)
        await timers(1)
        expect(blocked.mock.calls.length > 0).toBe(times > 0)
      }
      readable()
      vi.advanceTimersByTime(MINUTE)
      await timers(1)
      expect(statSync(path).size).toBe(0)
    })
  })
})

describe('what is said of an answer', () => {
  let running: RunningCommand
  let hours: RunningCommand
  beforeEach(() => {
    running = { engine: 'codex', words: 'plugin add', pid: 4242, began: Date.now() - 3 * MINUTE - 1_000, left: true }
    hours = { ...running, words: 'plugin marketplace list', began: Date.now() - 180 * MINUTE - 1_000 }
  })

  it.each([['codex', 'Codex'], ['claude', 'Claude Code']] as const)('%s\'s call that is not over, or was not recorded, has its reason and its line', (engine, name) => {
    const three = `${name} has been working (plugin add) for 3 minutes. Try again in a minute.`
    expect(notOver(engine, { ...NONE, timedOut: true, running })).toEqual({ reason: 'still running', line: three })
    expect(notOver(engine, { ...NONE, busy: true, running })).toEqual({ reason: 'busy', line: three })
    expect(notOver(engine, { ...NONE, busy: true, running: hours })).toEqual({
      reason: 'busy', line: `${name} has been working (plugin marketplace list) for 3 hours. If it does not end, restart this computer.`,
    })
    expect(notOver(engine, { ...NONE, unrecorded: 'ENOSPC' })).toEqual({
      reason: 'record ENOSPC', line: `Harness could not write its data folder (ENOSPC), so it did not run ${name}.`,
    })
  })

  it('any other answer is over', () => {
    for (const answer of [{ ...NONE, code: 0 }, { ...NONE, code: 1 }, NONE, { ...NONE, refused: true as const }, { ...NONE, timedOut: true as const }]) {
      expect(notOver('codex', answer)).toBeNull()
    }
  })

  it('a turn not had is an answer too', () => {
    expect(heldAs({ busy: running })).toEqual({ ...NONE, busy: true, running })
    expect(heldAs({ unrecorded: 'EACCES' })).toEqual({ ...NONE, unrecorded: 'EACCES' })
  })
})

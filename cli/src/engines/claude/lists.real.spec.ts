/**
 * What becomes of the Claude Code a list is asked of, on real processes: no signal of Harness's reaches it, and it ends by
 * itself once its input is closed, or once the process that asked is gone. The real one is never run: a Node script in a
 * throwaway folder notes what it is given and ends by itself. The clock is faked: the seconds are moved past.
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { startEngine, type EngineProcess } from '../../lib/engineProcess.js'
import { writeExecutable } from '../../testing/executableFixture.js'
import { alive } from '../../testing/spawnedRuns.js'

/** Taken before the clock is faked: a real process is waited for in real time, where vi.waitFor would move the faked one. */
const realTimeout = setTimeout, realNow = performance.now.bind(performance)

const SECOND = 1_000
const LISTED = [{ value: 'opus', displayName: 'Opus', description: '', efforts: [] }]
const CLI = fileURLToPath(new URL('../../..', import.meta.url))
const SOURCE = new URL('./lists.ts', import.meta.url).href
const q = JSON.stringify

/** `answers` the request, `floods` writes 1 MiB on after that, waiting while its pipe is full, and `silent` does neither. */
type Mode = 'answers' | 'floods' | 'silent'
/** Its pid comes last, once it notes the signals it gets. From the end of its input it goes on until the file `go` is there,
 *  as Claude Code goes on for 2 s. It ends by itself after 60 s. */
const FAKE = String.raw`
const { appendFileSync, existsSync, writeFileSync, writeSync } = require('node:fs')
const { join } = require('node:path')
const at = (name) => join(DIR, name)
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, () => appendFileSync(at('signals'), signal + ' '))
process.on('exit', (code) => writeFileSync(at('exited'), 'code ' + code))
setTimeout(() => process.exit(1), 60000)
const response = { models: [{ value: 'opus', displayName: 'Opus' }], commands: [] }
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const { request_id, request } = JSON.parse(line)
  if (MODE === 'silent' || request.subtype !== 'initialize') return
  writeSync(1, JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id, response } }) + '\n')
  if (MODE === 'floods') for (let line = 0; line < 1024; line++) writeSync(1, 'x'.repeat(1023) + '\n')
})
process.stdin.on('end', () => {
  writeFileSync(at('eof'), 'eof')
  setInterval(() => { if (existsSync(at('go'))) process.exit(0) }, 20)
})
appendFileSync(at('pid'), process.pid + '\n')
`

// Windows has its own.
describe.skipIf(process.platform === 'win32')('the Claude Code a list is asked of', () => {
  let listClaudeModels: typeof import('./lists.js').listClaudeModels
  let log: string[]
  let dir = ''
  let engine: EngineProcess | undefined
  const noted = (name: string): string | null => {
    try { return readFileSync(join(dir, name), 'utf8') } catch { return null }
  }
  const soon = async (check: () => void): Promise<void> => {
    for (const until = realNow() + 20_000; ;) {
      try { return check() } catch (error) { if (realNow() > until) throw error }
      await new Promise((resolve) => { realTimeout(resolve, 20) })
    }
  }
  const isNoted = (name: string, text: string): Promise<void> => soon(() => expect(noted(name)).toBe(text))
  const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms)
  /** Its pid, once it notes the signals it gets. */
  const started = async (): Promise<number> => {
    await soon(() => expect(noted('pid')).toMatch(/^\d+\n$/))
    return Number(noted('pid'))
  }
  /** The fake, as `claude`. Its path. */
  const claude = (mode: Mode): string => {
    const path = join(dir, 'claude')
    const values: Record<string, string> = { DIR: dir, MODE: mode }
    writeExecutable(path, `#!${process.execPath}\n${FAKE.replace(/DIR|MODE/g, (name) => q(values[name]))}`)
    return path
  }
  const ask = (mode: Mode) => listClaudeModels({ cwd: dir, cliVersion: 'x' }, {
    claudePath: claude(mode),
    start: (options) => (engine = startEngine(options)),
  })
  /** It has been given the end of its input; told to go, it ends by itself, and has had no signal. */
  const goesByItself = async (): Promise<void> => {
    await isNoted('eof', 'eof')
    writeFileSync(join(dir, 'go'), '')
    await isNoted('exited', 'code 0')
    expect(noted('signals')).toBeNull()
  }
  /** A process that asks, writes what it was told to a file, and then does [then]. It leads a group of its own, as a command
   *  in a terminal does. `ended` is its exit code, or the signal that ended it. */
  const starter = (mode: Mode, then: string): { pid: number; ended: Promise<unknown> } => {
    const script = `
      const { writeFileSync } = await import('node:fs')
      const { listClaudeModels } = await import(${q(SOURCE)})
      void listClaudeModels({ cwd: ${q(dir)}, cliVersion: 'x' }, { claudePath: ${q(claude(mode))} })
        .then((told) => writeFileSync(${q(join(dir, 'told'))}, JSON.stringify(told)))
      ${then}
    `
    const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], { cwd: CLI, stdio: ['ignore', 'ignore', 'inherit'], detached: true })
    onTestFinished(() => { child.kill('SIGKILL') })
    return { pid: child.pid!, ended: new Promise((resolve) => { child.once('exit', (code, signal) => resolve(code ?? signal)) }) }
  }

  beforeEach(async () => {
    dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'claude-lists-')))
    engine = undefined
    // Which ones wait and which are left is the module's own state, so each case has a module of its own: the real one,
    // which vitest.setup.ts stands in for.
    vi.resetModules()
    ;({ listClaudeModels } = await vi.importActual<typeof import('./lists.js')>('./lists.js'))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] })
    log = []
    vi.spyOn(console, 'log').mockImplementation((line: unknown) => { log.push(String(line)) })
  })
  afterEach(async () => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    const pid = Number(noted('pid'))
    // Never one that noted its end: its pid may be another process's by now.
    if (pid && noted('exited') === null) {
      try { process.kill(pid, 'SIGKILL') } catch { /* gone */ }
      await soon(() => expect(alive(pid)).toBe(false))
    }
    rmSync(dir, { recursive: true, force: true })
  }, 30_000)

  it.each<Mode>(['answers', 'floods'])('gets no signal after its answer, and ends by itself once its input closes (%s)', async (mode) => {
    expect(await ask(mode)).toEqual(LISTED)
    const pid = await started()
    await advance(10 * SECOND - 1)
    expect(alive(pid)).toBe(true)
    expect(noted('eof')).toBeNull()
    await advance(1)
    await goesByItself()
    expect(await engine!.ended).toBe(0)
    expect(log).toEqual([])
  })

  it('gets no signal at 15 s nor at 25 s', async () => {
    const read = ask('silent')
    const pid = await started()
    await advance(15 * SECOND)
    expect(await read).toBeNull()
    expect(alive(pid)).toBe(true)
    expect(noted('eof')).toBeNull()
    await advance(10 * SECOND)
    await goesByItself()
  })

  it('one that stays is left, and says so', async () => {
    expect(await ask('answers')).toEqual(LISTED)
    const pid = await started()
    await advance(10 * SECOND)
    await isNoted('eof', 'eof')
    expect(log).toEqual([])
    await advance(10 * SECOND)
    expect(log).toEqual([`[lists] claude left running · pid ${pid}`])
    expect(alive(pid)).toBe(true)
    expect(noted('signals')).toBeNull()
    process.kill(pid, 'SIGKILL')
    await soon(() => expect(log.slice(1)).toEqual([`[lists] claude ended · pid ${pid}`]))
    // Killed, it noted no end: its pid may be another process's by the cleanup.
    rmSync(join(dir, 'pid'))
  })

  const WAITS = 'setTimeout(() => {}, 60_000)'
  it.each<[string, string, Mode, (pid: number) => void, string]>([
    ['SIGKILLed', 'before its answer', 'silent', (pid) => { process.kill(pid, 'SIGKILL') }, 'SIGKILL'],
    ['SIGKILLed', 'after its answer', 'answers', (pid) => { process.kill(pid, 'SIGKILL') }, 'SIGKILL'],
    ['SIGINTed with its group', 'before its answer', 'silent', (pid) => { process.kill(-pid, 'SIGINT') }, 'SIGINT'],
    ['SIGINTed with its group', 'after its answer', 'answers', (pid) => { process.kill(-pid, 'SIGINT') }, 'SIGINT'],
    ['SIGHUPed with its group', 'before its answer', 'silent', (pid) => { process.kill(-pid, 'SIGHUP') }, 'SIGHUP'],
    ['SIGHUPed with its group', 'after its answer', 'answers', (pid) => { process.kill(-pid, 'SIGHUP') }, 'SIGHUP'],
  ])('goes by itself when the process that asked is %s, %s', async (_, __, mode, end, as) => {
    const { pid, ended } = starter(mode, WAITS)
    await started()
    if (mode === 'answers') await isNoted('told', q(LISTED))
    expect(noted('eof')).toBeNull()
    end(pid)
    expect(await ended).toBe(as)
    await goesByItself()
  })

  it('a process that only asks is not kept by it', async () => {
    expect(await starter('silent', '').ended).toBe(0)
    expect(noted('told')).toBeNull()
    await started()
    await goesByItself()
  })
})

/**
 * What becomes of the Claude Code a list is asked of, on real Windows (../../engines/claude/lists.ts): found by its bare
 * name and started by the runner, it is ended by nothing of Harness's, nor is the runner, and both go by themselves once its
 * input is closed or the process that asked is gone. lists.spec.ts has the rest, and lists.real.spec.ts the same on macOS and
 * Linux. The real Claude Code is never run: a fake is a Node script behind npm's own shim in a throwaway folder, and it ends
 * by itself. The clock is faked: the seconds are moved past. Windows only; it runs on Windows CI.
 *   cd cli && npx vitest run src/lib/windows/claudeLists.windows.real.spec.ts
 */
import { spawn } from 'node:child_process'
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeRoot } from '../../testing/removeRoot.js'
import { alive } from '../../testing/spawnedRuns.js'
import { startEngine, type EngineProcess, type EngineStart } from '../engineProcess.js'
import { WindowsProgramRefused } from './program.js'

/** Taken before the clock is faked: a real process is waited for in real time, where vi.waitFor would move the faked one. */
const realTimeout = setTimeout, realNow = performance.now.bind(performance)

const SECOND = 1_000
const LISTED = [{ value: 'opus', displayName: 'Opus', description: '', efforts: [] }]
const CLI = fileURLToPath(new URL('../../..', import.meta.url))
const LISTS = new URL('../../engines/claude/lists.ts', import.meta.url).href
const PROCESS = new URL('../engineProcess.ts', import.meta.url).href
/** What npm's shim of Codex, the fixture, runs beside it, and what Claude Code's does. */
const CODEX_SCRIPT = 'node_modules\\@openai\\codex\\bin\\codex.js', CLAUDE_SCRIPT = 'node_modules\\@anthropic-ai\\claude-code\\cli.js'
const q = JSON.stringify

/** `answers` the request, `floods` writes 1 MiB on after that, waiting while its pipe is full, and `silent` does neither. */
type Mode = 'answers' | 'floods' | 'silent'
/** Its pid comes before its answer, so an ask that was answered has noted it. From the end of its input it goes on until the
 *  file `go` is there, as Claude Code goes on for 2 s. It ends by itself after 60 s. */
const FAKE = String.raw`
const { appendFileSync, existsSync, writeFileSync, writeSync } = require('node:fs')
const { join } = require('node:path')
const at = (name) => join(DIR, name)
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

let dir = ''
let listClaudeModels: typeof import('../../engines/claude/lists.js').listClaudeModels
let engine: EngineProcess | undefined
let log: string[] = []
/** What the starts threw. */
let thrown: unknown[] = []
/** The pids seen gone: a later process can be given one. */
let over = new Set<number>()
/** Ends the process that asked, where it is not this one, and gives its exit code or the signal that ended it. */
let endAsker = async (): Promise<unknown> => null

const at = (...names: string[]): string => join(dir, ...names)
const noted = (name: string): string | null => {
  try {
    return readFileSync(at(name), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}
/** Whole lines alone: part of a number is another pid. */
const pids = (name: 'runner' | 'pid'): number[] => (noted(name) ?? '').split('\n').slice(0, -1).map(Number)
const soon = async <T>(check: () => T): Promise<T> => {
  for (const until = realNow() + 20_000; ;) {
    try { return check() } catch (error) { if (realNow() > until) throw error }
    await new Promise((resolve) => { realTimeout(resolve, 20) })
  }
}
const isNoted = (name: string, text: string): Promise<void> => soon(() => expect(noted(name)).toBe(text))
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms)
/** The pids of the runner and of the fake, once both are noted. */
const started = (): Promise<[number, number]> => soon(() => {
  const both = [...pids('runner'), ...pids('pid')]
  expect(both).toHaveLength(2)
  return both as [number, number]
})
/** Those noted that still run, the runner first. */
const running = (): number[] => [...pids('runner'), ...pids('pid')].filter((pid) => {
  if (!alive(pid)) over.add(pid)
  return !over.has(pid)
})
/** It has been given the end of its input, and both go on; told to go, it ends by itself, and the runner with it. */
const goesByItself = async (both: number[]): Promise<void> => {
  await isNoted('eof', 'eof')
  expect(running()).toEqual(both)
  writeFileSync(at('go'), '')
  await isNoted('exited', 'code 0')
  await soon(() => expect(running()).toEqual([]))
}

/** Makes [folders] and System32 this process's search path, however its name is spelled. */
function searchPath(...folders: string[]): void {
  const path = [...folders, join(process.env.SystemRoot ?? '', 'System32')].join(';')
  for (const name of Object.keys(process.env)) if (name.toLowerCase() === 'path') vi.stubEnv(name, path)
}

/** npm's shim as `claude.cmd`, and the fake it runs, on the search path. */
function install(mode: Mode): void {
  // Its CRLF line ends are kept.
  const shim = readFileSync(join(import.meta.dirname, 'fixtures', 'npm-codex.cmd'), 'utf8')
  writeFileSync(at('claude.cmd'), shim.replace(CODEX_SCRIPT, () => CLAUDE_SCRIPT))
  const script = at(CLAUDE_SCRIPT)
  mkdirSync(dirname(script), { recursive: true })
  const values: Record<string, string> = { DIR: dir, MODE: mode }
  writeFileSync(script, FAKE.replace(/DIR|MODE/g, (name) => q(values[name])))
  // Node's folder is there for the shim, the fake's first: npm's shims, a real Claude Code's among them, can be in Node's.
  searchPath(dir, dirname(process.execPath))
}

/** The models, asked by this process of the `claude` on its search path. */
function ask() {
  const start = (options: EngineStart): EngineProcess => {
    try {
      engine = startEngine(options)
      appendFileSync(at('runner'), `${engine.pid}\n`)
      return engine
    } catch (error) {
      thrown.push(error)
      throw error
    }
  }
  return listClaudeModels({ cwd: dir, cliVersion: 'x' }, { claudePath: 'claude', start })
}

/** Asks from a process of its own, which writes what it was told to a file and waits until `endAsker`. */
function askElsewhere(): void {
  const script = `
    const { appendFileSync, writeFileSync } = await import('node:fs')
    const { listClaudeModels } = await import(${q(LISTS)})
    const { startEngine } = await import(${q(PROCESS)})
    const start = (options) => {
      const engine = startEngine(options)
      appendFileSync(${q(at('runner'))}, engine.pid + '\\n')
      return engine
    }
    setTimeout(() => {}, 60_000)
    const told = await listClaudeModels({ cwd: ${q(dir)}, cliVersion: 'x' }, { claudePath: 'claude', start })
    writeFileSync(${q(at('told'))}, JSON.stringify(told))
  `
  const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], {
    cwd: CLI, stdio: ['ignore', 'ignore', 'inherit'], windowsHide: true,
  })
  const ended = new Promise((resolve) => { child.once('exit', (code, signal) => resolve(code ?? signal)) })
  endAsker = () => {
    // TerminateProcess, as any signal is on Windows.
    child.kill()
    return ended
  }
}

describe.runIf(process.platform === 'win32')('the Claude Code a list is asked of, on real Windows', { timeout: 60_000 }, () => {
  beforeEach(async () => {
    dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'claude-lists-')))
    engine = undefined
    thrown = []
    over = new Set()
    endAsker = async () => null
    // A person's own engine is named by neither. Empty, so no file of Harness's environment fills them.
    for (const name of ['CLAUDE_PATH', 'CODEX_PATH']) vi.stubEnv(name, '')
    // Where Windows has the home folder: the module below reads it as it loads.
    vi.stubEnv('USERPROFILE', dir)
    // Without Node's own folder until a fake is first on it: npm's shims can be there, a real Claude Code's among them.
    searchPath(dir)
    // Which ones wait and which are left is the module's own state, so each case has a module of its own: the real one,
    // which vitest.setup.ts stands in for.
    vi.resetModules()
    ;({ listClaudeModels } = await vi.importActual<typeof import('../../engines/claude/lists.js')>('../../engines/claude/lists.js'))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] })
    log = []
    vi.spyOn(console, 'log').mockImplementation((line: unknown) => { log.push(String(line)) })
  }, 30_000)
  afterEach(async () => {
    vi.restoreAllMocks()
    vi.useRealTimers()
    vi.unstubAllEnvs()
    await endAsker()
    const ended = new Set<number>()
    await soon(() => {
      const left = running()
      // Never one that noted its end, and none twice: its pid may be another process's by now. The runner ends with it, and
      // is waited for too: its fake may not have noted a pid yet.
      for (const pid of pids('pid').filter((pid) => left.includes(pid) && !ended.has(pid))) {
        if (noted('exited') !== null) continue
        ended.add(pid)
        try { process.kill(pid, 'SIGKILL') } catch { /* gone */ }
      }
      expect(left).toEqual([])
    })
    await removeRoot(dir)
  }, 30_000)

  it.each<[string, Mode]>([
    ['answers through the runner, and both go on until its input closes 10 s after', 'answers'],
    ['what it writes on after its answer does not hold it', 'floods'],
  ])('%s', async (_, mode) => {
    install(mode)
    expect(await ask()).toEqual(LISTED)
    const both = await started()
    await advance(10 * SECOND - 1)
    expect(running()).toEqual(both)
    expect(noted('eof')).toBeNull()
    await advance(1)
    await goesByItself(both)
    expect(await engine!.ended).toBe(0)
    expect(log).toEqual([])
  })

  it('nothing is ended at 15 s nor at 25 s', async () => {
    install('silent')
    const models = ask()
    const both = await started()
    await advance(15 * SECOND)
    expect(await models).toBeNull()
    expect(running()).toEqual(both)
    expect(noted('eof')).toBeNull()
    await advance(10 * SECOND)
    await goesByItself(both)
  })

  it('one that stays is left, and says so', async () => {
    install('answers')
    expect(await ask()).toEqual(LISTED)
    const both = await started()
    await advance(10 * SECOND)
    await isNoted('eof', 'eof')
    expect(log).toEqual([])
    await advance(10 * SECOND)
    expect(log).toEqual([`[lists] claude left running · pid ${both[0]}`])
    await goesByItself(both)
    await soon(() => expect(log.slice(1)).toEqual([`[lists] claude ended · pid ${both[0]}`]))
  })

  it.each<[string, Mode]>([
    ['before its answer', 'silent'],
    ['after its answer', 'answers'],
  ])('goes by itself when the process that asked is ended, %s', async (_, mode) => {
    install(mode)
    askElsewhere()
    const both = await started()
    if (mode === 'answers') await isNoted('told', q(LISTED))
    expect(noted('eof')).toBeNull()
    expect(await endAsker()).toBe('SIGTERM')
    await goesByItself(both)
  })

  it('no claude is null', async () => {
    expect(await ask()).toBeNull()
    expect(thrown).toEqual([expect.objectContaining({ code: 'ENOENT' })])
    expect(noted('runner')).toBeNull()
  })

  it('a claude.cmd that is no shim is null', async () => {
    writeFileSync(at('claude.cmd'), '@echo off\r\nstart other %*\r\n')
    expect(await ask()).toBeNull()
    expect(thrown).toEqual([expect.any(WindowsProgramRefused)])
    expect(noted('runner')).toBeNull()
  })
})

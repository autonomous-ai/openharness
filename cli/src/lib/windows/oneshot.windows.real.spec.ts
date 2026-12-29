/**
 * What becomes of a one-shot of Claude Code and of Codex, on real Windows (../oneshot.ts): a plain hidden child with no runner,
 * it is ended by nothing of Harness's while its service runs, and goes by itself once its input is closed. Its service's end
 * does end it, with Node's job: that limit is kept, and the last cases say so. oneshot.ends.spec.ts has the rest, and
 * oneshot.real.spec.ts the same on macOS and Linux, where a service's end does not end it. The real engines are never run: a
 * fake is a Node script behind npm's own shim in a throwaway folder, and it ends by itself. The clock is faked: the seconds
 * are moved past. Windows only; it runs on Windows CI.
 *   cd cli && npx vitest run src/lib/windows/oneshot.windows.real.spec.ts
 */
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeRoot } from '../../testing/removeRoot.js'
import { alive } from '../../testing/spawnedRuns.js'

// A person's own engine is named by neither, and no file of Harness's environment fills them as a module loads it.
vi.hoisted(() => { process.env.HARNESS_ENV_FILE = process.env.DOTENV_CONFIG_PATH = process.env.CLAUDE_PATH = process.env.CODEX_PATH = '' })

type Engine = 'claude' | 'codex'
const BOTH: Engine[] = ['claude', 'codex']

const SECOND = 1_000
const CLI = fileURLToPath(new URL('../../..', import.meta.url))
const SOURCE = new URL('../oneshot.ts', import.meta.url).href
const q = JSON.stringify
/** Taken before the clock is faked: a real process is waited for in real time, where vi.waitFor would move the faked one. */
const realTimeout = setTimeout, realNow = performance.now.bind(performance)
/** What npm's shim of each runs, beside it. */
const SCRIPTS = { claude: 'node_modules\\@anthropic-ai\\claude-code\\cli.js', codex: 'node_modules\\@openai\\codex\\bin\\codex.js' }

/** As Claude Code it `answers` its prompt, or is `silent`. */
type Mode = 'answers' | 'silent'
/** Its pid comes last, once it would note its end. From the end of its input it goes on until the file `go` is there. As
 *  Codex it has made its file by then, and writes its answer only if that is still there. It ends by itself after 60 s. */
const FAKE = String.raw`
const { appendFileSync, existsSync, writeFileSync, writeSync } = require('node:fs')
const { join } = require('node:path')
const at = (name) => join(DIR, name)
process.on('exit', (code) => appendFileSync(at('exited'), process.pid + ' code ' + code + '\n'))
setTimeout(() => process.exit(1), 60000)
const named = process.argv.indexOf('--output-last-message')
const file = named < 0 ? null : process.argv[named + 1]
let prompt = ''
process.stdin.on('data', (chunk) => {
  prompt += chunk
  if (file || prompt.endsWith('\n')) writeFileSync(at('prompt'), prompt)
  if (!file && prompt.endsWith('\n') && MODE === 'answers') writeSync(1, JSON.stringify({ type: 'result', result: 'yes' }) + '\n')
})
process.stdin.on('end', () => {
  if (file && prompt) writeFileSync(file, '')
  writeFileSync(at('eof'), 'eof')
  setInterval(() => {
    if (!existsSync(at('go'))) return
    if (file && prompt) {
      if (!existsSync(file)) process.exit(4)
      writeFileSync(file, 'yes')
    }
    process.exit(0)
  }, 20)
})
appendFileSync(at('pid'), process.pid + '\n')
`

let dir = ''
let own: typeof import('../oneshot.js')
let log: string[] = []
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
const pids = (): number[] => (noted('pid') ?? '').split('\n').slice(0, -1).map(Number)
const notedItsEnd = (pid: number): boolean => (noted('exited') ?? '').split('\n').some((line) => line.startsWith(`${pid} `))
const soon = async <T>(check: () => T): Promise<T> => {
  for (const until = realNow() + 20_000; ;) {
    try { return check() } catch (error) { if (realNow() > until) throw error }
    await new Promise((resolve) => { realTimeout(resolve, 20) })
  }
}
const isNoted = (name: string, text: string): Promise<void> => soon(() => expect(noted(name)).toBe(text))
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms)
/** The fake's pid, once it is noted. */
const started = (): Promise<number> => soon(() => {
  expect(pids()).toHaveLength(1)
  return pids()[0]!
})
/** It has been given its prompt. */
const asked = (): Promise<void> => soon(() => expect(noted('prompt')).not.toBeNull())
/** Those noted that still run. */
const running = (): number[] => pids().filter((pid) => {
  if (!alive(pid)) over.add(pid)
  return !over.has(pid)
})
/** It has been given the end of its input, and goes on; told to go, it ends by itself. */
const goesByItself = async (pid: number): Promise<void> => {
  await isNoted('eof', 'eof')
  expect(running()).toEqual([pid])
  writeFileSync(at('go'), '')
  await isNoted('exited', `${pid} code 0\n`)
  await soon(() => expect(running()).toEqual([]))
}
const run = (engine: Engine) => {
  const answer = own.runRouterOneShot(engine, { prompt: 'p', cwd: dir, timeoutMs: 12 * SECOND })
  // Looked at by the case, which may first wait for the process.
  answer.catch(() => {})
  return answer
}
/** A second one is refused, and not started. One that were started would wait for the faked clock. */
const refused = async (engine: Engine, pid: number): Promise<void> => {
  let told: unknown
  run(engine).then((answer) => { told = answer }, (error: unknown) => { told = error })
  await soon(() => expect(told).toMatchObject({ code: 'ONE_SHOT_RUNNING' }))
  expect(pids()).toEqual([pid])
}
const codexFilesGone = (): Promise<void> =>
  soon(() => expect(readdirSync(dir).filter((name) => name.startsWith('.codex-recap-'))).toEqual([]))

/** Makes [folders] and System32 this process's search path, however its name is spelled. */
function searchPath(...folders: string[]): void {
  const path = [...folders, join(process.env.SystemRoot ?? '', 'System32')].join(';')
  for (const name of Object.keys(process.env)) if (name.toLowerCase() === 'path') vi.stubEnv(name, path)
}

/** npm's shim of [engine], and the fake it runs, on the search path. */
function install(engine: Engine, mode: Mode = 'silent'): void {
  // Its CRLF line ends are kept.
  const shim = readFileSync(join(import.meta.dirname, 'fixtures', 'npm-codex.cmd'), 'utf8')
  writeFileSync(at(`${engine}.cmd`), shim.replace(SCRIPTS.codex, () => SCRIPTS[engine]))
  const script = at(SCRIPTS[engine])
  mkdirSync(dirname(script), { recursive: true })
  const values: Record<string, string> = { DIR: dir, MODE: mode }
  writeFileSync(script, FAKE.replace(/DIR|MODE/g, (name) => q(values[name])))
  // Node's folder is there for the shim, the fake's first: npm's shims, a real engine's among them, can be in Node's.
  searchPath(dir, dirname(process.execPath))
}

/** Does [body] in a process of its own, which then waits until `endAsker`. Its clock is real. */
function elsewhere(body: string): void {
  const script = `
    const { configureRouterOneShot, runRouterOneShot, setRouterOneShotDeviceConnected } = await import(${q(SOURCE)})
    const asks = (engine) => runRouterOneShot(engine, { prompt: 'p', cwd: ${q(dir)}, timeoutMs: 120_000 })
    const warms = () => {
      configureRouterOneShot({ engine: 'claude', cwd: ${q(dir)} })
      setRouterOneShotDeviceConnected(true)
    }
    ${body}
    setTimeout(() => {}, 60_000)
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

describe.runIf(process.platform === 'win32')('a one-shot on real Windows', { timeout: 60_000 }, () => {
  beforeEach(async () => {
    dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'oneshot-windows-')))
    over = new Set()
    endAsker = async () => null
    // The home folder, and the engines' own install folders in it, which are looked in too.
    for (const name of ['HOME', 'USERPROFILE']) vi.stubEnv(name, dir)
    vi.stubEnv('LOCALAPPDATA', at('AppData', 'Local'))
    vi.stubEnv('APPDATA', at('AppData', 'Roaming'))
    // Without Node's own folder until a fake is first on it: npm's shims can be there, a real engine's among them.
    searchPath(dir)
    // Which run on, and the pool, are the module's own, so each case has a module of its own.
    vi.resetModules()
    own = await import('../oneshot.js')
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
      // Never one that noted its end, and none twice: its pid may be another process's by now.
      for (const pid of left.filter((pid) => !ended.has(pid) && !notedItsEnd(pid))) {
        ended.add(pid)
        try { process.kill(pid, 'SIGKILL') } catch { /* gone */ }
      }
      expect(left).toEqual([])
    })
    await removeRoot(dir)
  }, 30_000)

  it('claude answered: 10 s later a second is refused, and it goes by itself', async () => {
    install('claude', 'answers')
    expect(await run('claude')).toEqual({ text: 'yes', sessionId: null })
    const pid = await started()
    await advance(10 * SECOND)
    await refused('claude', pid)
    await goesByItself(pid)
    expect(log).toEqual([])
  })

  it('codex answers as it goes by itself, and its file goes too', async () => {
    install('codex')
    const answer = run('codex')
    const pid = await started()
    await goesByItself(pid)
    expect(await answer).toEqual({ text: 'yes', sessionId: null })
    await codexFilesGone()
    expect(log).toEqual([])
  })

  it.each(BOTH)('%s over its budget: a second is refused, and it goes by itself', async (engine) => {
    install(engine)
    const answer = run(engine)
    const pid = await started()
    await asked()
    await advance(12 * SECOND)
    await expect(answer).rejects.toMatchObject({ failure: 'timed out after 12000ms' })
    await refused(engine, pid)
    await goesByItself(pid)
    await codexFilesGone()
  })

  it('a warm Claude Code dropped at its start: a second is refused, and it has no end of its input before 30 s', async () => {
    install('claude')
    own.configureRouterOneShot({ engine: 'claude', cwd: dir })
    own.setRouterOneShotDeviceConnected(true)
    const pid = await started()
    own.shutdownRouterOneShot()
    await refused('claude', pid)
    await advance(29 * SECOND)
    expect(running()).toEqual([pid])
    expect(noted('eof')).toBeNull()
    await advance(SECOND)
    await goesByItself(pid)
    expect(noted('prompt')).toBeNull()
  })

  it.each(BOTH)('%s is a plain child: the one named as left is the engine itself', async (engine) => {
    install(engine)
    const answer = run(engine)
    const pid = await started()
    await asked()
    await advance(12 * SECOND)
    await expect(answer).rejects.toThrow()
    await isNoted('eof', 'eof')
    await advance(60 * SECOND)
    expect(log).toEqual([`[one-shot] ${engine} left running · pid ${pid}`])
    await goesByItself(pid)
    await soon(() => expect(log.slice(1)).toEqual([`[one-shot] ${engine} ended · pid ${pid}`]))
  })

  // The limit kept (docs/windows-rules.md, rule 1): nothing more than its service stands beside a worker that waits.
  it.each<[string, Engine, string, boolean]>([
    ['Claude asked', 'claude', 'void asks("claude")', true],
    ['Claude warm', 'claude', 'warms()', false],
    ['Codex asked', 'codex', 'void asks("codex")', true],
  ])('its service\'s end ends it: %s', async (_, engine, body, prompted) => {
    install(engine)
    elsewhere(body)
    const pid = await started()
    if (prompted) await asked()
    expect(running()).toEqual([pid])
    expect(await endAsker()).toBe('SIGTERM')
    await soon(() => expect(running()).toEqual([]))
    expect(noted('exited')).toBeNull()
  })
})

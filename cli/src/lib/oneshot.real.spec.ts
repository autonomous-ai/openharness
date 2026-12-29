/**
 * What becomes of a one-shot of Claude Code and of Codex, on real processes: no signal of Harness's reaches it, and it ends
 * by itself once its input is closed, or once the process that asked is gone. The real engines are never run: a fake is a
 * Node script in a throwaway folder, that folder the whole search path, which notes what it is given and ends by itself. The
 * clock is faked: the seconds are moved past. oneshot.ends.spec.ts has the rest, on both ends of a fake's pipes.
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { writeExecutable } from '../testing/executableFixture.js'
import { alive, commandLines } from '../testing/spawnedRuns.js'
import type { OneShotOptions } from './oneshot.js'

// A person's own engine is named by neither, and no file of Harness's environment fills them as a module loads it.
vi.hoisted(() => { process.env.HARNESS_ENV_FILE = process.env.DOTENV_CONFIG_PATH = process.env.CLAUDE_PATH = process.env.CODEX_PATH = '' })

type Engine = 'claude' | 'codex'
const BOTH: Engine[] = ['claude', 'codex']

const SECOND = 1_000
const CLI = fileURLToPath(new URL('../..', import.meta.url))
const SOURCE = new URL('./oneshot.ts', import.meta.url).href
const q = JSON.stringify
/** Taken before the clock is faked: a real process is waited for in real time, where vi.waitFor would move the faked one. */
const realTimeout = setTimeout, realNow = performance.now.bind(performance)

/** As Claude Code it `answers` its prompt, `floods` writes 1 MiB on after that, waiting while its pipe is full, and `silent`
 *  does neither. */
type Mode = 'answers' | 'floods' | 'silent'
/** Its pid comes last, once it notes the signals it gets. From the end of its input it goes on until the file `go` is there.
 *  As Codex it has made its file by then, and writes its answer only if that is still there. It ends by itself after 60 s. */
const FAKE = String.raw`
const { appendFileSync, existsSync, writeFileSync, writeSync } = require('node:fs')
const { join } = require('node:path')
const at = (name) => join(DIR, name)
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, () => appendFileSync(at('signals'), signal + ' '))
process.on('exit', (code) => writeFileSync(at('exited'), 'code ' + code))
setTimeout(() => process.exit(1), 60000)
const named = process.argv.indexOf('--output-last-message')
const file = named < 0 ? null : process.argv[named + 1]
let prompt = ''
process.stdin.on('data', (chunk) => {
  prompt += chunk
  if (file || prompt.endsWith('\n')) writeFileSync(at('prompt'), prompt)
  if (file || !prompt.endsWith('\n') || MODE === 'silent') return
  writeSync(1, JSON.stringify({ type: 'result', result: 'yes' }) + '\n')
  if (MODE === 'floods') for (let line = 0; line < 1024; line++) writeSync(1, 'x'.repeat(1023) + '\n')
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

// Windows has its own.
describe.skipIf(process.platform === 'win32')('a one-shot on real processes', () => {
  let own: typeof import('./oneshot.js')
  let dir = ''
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
  /** The fake as [engine], which the search path has and nothing else. */
  const install = (engine: Engine, mode: Mode = 'silent'): void => {
    const values: Record<string, string> = { DIR: dir, MODE: mode }
    writeExecutable(join(dir, engine), `#!${process.execPath}\n${FAKE.replace(/DIR|MODE/g, (name) => q(values[name]))}`)
  }
  /** Its pid, once it notes the signals it gets. */
  const started = async (): Promise<number> => {
    await soon(() => expect(noted('pid')).toMatch(/^\d+\n$/))
    return Number(noted('pid'))
  }
  /** It has been given its prompt. */
  const asked = (): Promise<void> => soon(() => expect(noted('prompt')).not.toBeNull())
  const run = (engine: Engine, options: Partial<OneShotOptions> = {}) => {
    const answer = own.runRouterOneShot(engine, { prompt: 'p', cwd: dir, timeoutMs: 12 * SECOND, ...options })
    // Looked at by the case, which may first wait for the process.
    answer.catch(() => {})
    return answer
  }
  const codexFiles = (): string[] => readdirSync(dir).filter((name) => name.startsWith('.codex-recap-'))
  /** It has been given the end of its input; told to go, it ends by itself, and has had no signal. */
  const goesByItself = async (): Promise<void> => {
    await isNoted('eof', 'eof')
    writeFileSync(join(dir, 'go'), '')
    await isNoted('exited', 'code 0')
    expect(noted('signals')).toBeNull()
  }
  /** A process that does [body]. It leads a group of its own, as a command in a terminal does. `ended` is its exit code, or
   *  the signal that ended it. Its clock is real. */
  const starter = (body: string): { pid: number; ended: Promise<unknown> } => {
    const script = `
      const { writeFileSync } = await import('node:fs')
      const { configureRouterOneShot, runRouterOneShot, setRouterOneShotDeviceConnected, shutdownRouterOneShot } = await import(${q(SOURCE)})
      const asks = (engine) => runRouterOneShot(engine, { prompt: 'p', cwd: ${q(dir)}, timeoutMs: 120_000 })
      const warms = () => {
        configureRouterOneShot({ engine: 'claude', cwd: ${q(dir)} })
        setRouterOneShotDeviceConnected(true)
      }
      ${body}
    `
    const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], { cwd: CLI, stdio: ['ignore', 'ignore', 'inherit'], detached: true })
    onTestFinished(() => { child.kill('SIGKILL') })
    return { pid: child.pid!, ended: new Promise((resolve) => { child.once('exit', (code, signal) => resolve(code ?? signal)) }) }
  }

  beforeEach(async () => {
    dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'oneshot-real-')))
    vi.stubEnv('PATH', dir)
    // Which run on, and the pool, are the module's own, so each case has a module of its own.
    vi.resetModules()
    own = await import('./oneshot.js')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] })
    vi.spyOn(console, 'log').mockImplementation(() => {})
  })
  afterEach(async () => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    const pid = Number(noted('pid'))
    // Never one that noted its end, nor one a signal ended before it could: its pid may be another process's by now.
    if (pid && noted('exited') === null && commandLines([pid]).get(pid)?.includes(dir)) {
      try { process.kill(pid, 'SIGKILL') } catch { /* gone */ }
      await soon(() => expect(alive(pid)).toBe(false))
    }
    rmSync(dir, { recursive: true, force: true })
  }, 30_000)

  it.each<Mode>(['answers', 'floods'])('goes by itself after its answer (%s)', async (mode) => {
    install('claude', mode)
    expect(await run('claude')).toEqual({ text: 'yes', sessionId: null })
    expect(alive(await started())).toBe(true)
    await goesByItself()
  })

  it('codex answers as it goes by itself, and its file goes too', async () => {
    install('codex')
    const answer = run('codex')
    await goesByItself()
    expect(await answer).toEqual({ text: 'yes', sessionId: null })
    await soon(() => expect(codexFiles()).toEqual([]))
  })

  it.each(BOTH)('goes by itself over its budget: %s', async (engine) => {
    install(engine)
    const answer = run(engine)
    const pid = await started()
    await asked()
    await advance(12 * SECOND)
    await expect(answer).rejects.toMatchObject({ failure: 'timed out after 12000ms' })
    expect(alive(pid)).toBe(true)
    await goesByItself()
    await soon(() => expect(codexFiles()).toEqual([]))
  })

  it.each(BOTH)('goes by itself when it is aborted: %s', async (engine) => {
    install(engine)
    const stop = new AbortController(), answer = run(engine, { signal: stop.signal })
    const pid = await started()
    await asked()
    stop.abort()
    await expect(answer).rejects.toMatchObject({ name: 'AbortError' })
    expect(alive(pid)).toBe(true)
    await goesByItself()
    await soon(() => expect(codexFiles()).toEqual([]))
  })

  it('a warm Claude Code dropped at its start has no end of its input before 30 s', async () => {
    install('claude')
    own.configureRouterOneShot({ engine: 'claude', cwd: dir })
    own.setRouterOneShotDeviceConnected(true)
    const pid = await started()
    own.shutdownRouterOneShot()
    await advance(29 * SECOND)
    expect(alive(pid)).toBe(true)
    expect(noted('eof')).toBeNull()
    await advance(SECOND)
    await goesByItself()
    expect(noted('prompt')).toBeNull()
  })

  const KEPT = 'setTimeout(() => {}, 60_000)'
  describe.each<[string, (pid: number) => void, string]>([
    ['SIGKILLed', (pid) => { process.kill(pid, 'SIGKILL') }, 'SIGKILL'],
    ['SIGINTed with its group', (pid) => { process.kill(-pid, 'SIGINT') }, 'SIGINT'],
    ['SIGHUPed with its group', (pid) => { process.kill(-pid, 'SIGHUP') }, 'SIGHUP'],
  ])('goes by itself when the process that asked is %s', (_, end, as) => {
    it.each<[string, Engine, string, boolean]>([
      ['Claude asked', 'claude', 'void asks("claude")', true],
      ['Claude warm', 'claude', 'warms()', false],
      ['Codex asked', 'codex', 'void asks("codex")', true],
    ])('%s', async (_name, engine, body, prompted) => {
      install(engine)
      const { pid, ended } = starter(`${body}\n${KEPT}`)
      await started()
      if (prompted) await asked()
      end(pid)
      expect(await ended).toBe(as)
      await goesByItself()
    })
  })

  it('goes by itself when the process that asked ends with a warm one', async () => {
    install('claude')
    const { pid, ended } = starter(`process.once('exit', () => shutdownRouterOneShot())\nprocess.once('SIGTERM', () => process.exit(0))\nwarms()\n${KEPT}`)
    await started()
    process.kill(pid, 'SIGTERM')
    expect(await ended).toBe(0)
    await goesByItself()
  })

  it('a process that only asks has its answer and ends', async () => {
    install('claude', 'answers')
    const { ended } = starter(`writeFileSync(${q(join(dir, 'told'))}, (await asks('claude')).text)`)
    expect(await ended).toBe(0)
    expect(noted('told')).toBe('yes')
    await goesByItself()
  })

  it('a ready worker keeps no process', async () => {
    install('claude')
    expect(await starter('warms()').ended).toBe(0)
    await started()
    await goesByItself()
  })
})

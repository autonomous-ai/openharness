/**
 * The sign-in status read on real Windows (../engineAccount.ts): through the runner, its program found where the environment
 * spells the search path `Path`, and nothing of Harness's ends it, but Codex's still running a minute after its answer
 * (#5995). engineAccount.spec.ts has the rest, and
 * engineAccount.real.spec.ts the same on macOS and Linux. The real engines are never run: a fake is a Node script behind
 * npm's own shim in a throwaway folder, and it ends by itself. The clock of these cases is faked: 5 s and a minute are moved
 * past. Windows only; it runs on Windows CI.
 *   cd cli && npx vitest run src/lib/windows/engineAccount.windows.real.spec.ts
 */
import { spawn } from 'node:child_process'
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeRoot } from '../../testing/removeRoot.js'
import { alive } from '../../testing/spawnedRuns.js'
import { startEngine, type EngineStart } from '../engineProcess.js'
import { WindowsProgramRefused } from './program.js'

type Engine = 'claude' | 'codex'

const CLI = fileURLToPath(new URL('../../..', import.meta.url))
const ACCOUNT = new URL('../engineAccount.ts', import.meta.url).href
const PROCESS = new URL('../engineProcess.ts', import.meta.url).href
/** Taken before the clock is faked: a real process is waited for in real time, where vi.waitFor would move the faked one. */
const realTimeout = setTimeout, realNow = performance.now.bind(performance)

/** What npm's shim of each runs, beside it. */
const SCRIPTS = { claude: 'node_modules\\@anthropic-ai\\claude-code\\cli.js', codex: 'node_modules\\@openai\\codex\\bin\\codex.js' }
/** Any of these answers without the engine. */
const KEYS = ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX']
const YES = '{"loggedIn":true}'

// Its pid comes after what it prints, so nothing is written to a pipe whose reader the case has ended.
const FAKE = String.raw`
const { appendFileSync, existsSync, writeFileSync, writeSync } = require('node:fs')
const { join } = require('node:path')
const at = (name) => join(DIR, name)
process.on('exit', () => appendFileSync(at('exited'), process.pid + '\n'))
setTimeout(() => process.exit(1), 60000)
if (PRINTS) writeSync(1, PRINTS)
appendFileSync(at('pid'), process.pid + '\n')
if (EXITS !== null) process.exit(EXITS)
setInterval(() => {
  if (!existsSync(at('go'))) return
  writeFileSync(at('done'), 'done')
  process.exit(0)
}, 20)
`

let dir = ''
let engineAccount: typeof import('../engineAccount.js').engineAccount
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
const pids = (name: 'runner' | 'pid' | 'exited'): number[] => (noted(name) ?? '').split('\n').slice(0, -1).map(Number)
const soon = async <T>(check: () => T): Promise<T> => {
  for (const until = realNow() + 20_000; ;) {
    try { return check() } catch (error) { if (realNow() > until) throw error }
    await new Promise((resolve) => { realTimeout(resolve, 20) })
  }
}
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const go = (): void => writeFileSync(at('go'), '')
const done = (): Promise<void> => soon(() => expect(noted('done')).toBe('done'))
/** The pids of the runner and of the fake, once both are noted. */
const started = (): Promise<[number, number]> => soon(() => {
  const both = [...pids('runner'), ...pids('pid')]
  expect(both).toHaveLength(2)
  return both as [number, number]
})
/** Those noted that still run, the runners first. */
const running = (): number[] => [...pids('runner'), ...pids('pid')].filter((pid) => {
  if (!alive(pid)) over.add(pid)
  return !over.has(pid)
})
const gone = (): Promise<void> => soon(() => expect(running()).toEqual([]))

/** npm's shim of [engine], and the fake it runs: it [prints], and ends at once with the code it [exits] with, or with 0 once
 *  the file `go` is there. */
function install(engine: Engine, { prints = '', exits = null }: { prints?: string; exits?: number | null }): void {
  // Its CRLF line ends are kept.
  const shim = readFileSync(join(import.meta.dirname, 'fixtures', 'npm-codex.cmd'), 'utf8')
  writeFileSync(at(`${engine}.cmd`), shim.replace(SCRIPTS.codex, () => SCRIPTS[engine]))
  const script = at(SCRIPTS[engine])
  mkdirSync(dirname(script), { recursive: true })
  const values: Record<string, unknown> = { DIR: dir, PRINTS: prints, EXITS: exits }
  writeFileSync(script, FAKE.replace(/DIR|PRINTS|EXITS/g, (name) => JSON.stringify(values[name])))
}

/** A copy of this process's environment, with [folders] and System32 its search path, spelled `Path` alone, as Windows
 *  spells it. */
function environment(...folders: string[]): NodeJS.ProcessEnv {
  const others = Object.entries(process.env).filter(([name]) => ![...KEYS, 'PATH'].includes(name.toUpperCase()))
  const path = [...folders, join(process.env.SystemRoot ?? '', 'System32')]
  return { ...Object.fromEntries(others), Path: path.join(';') }
}

/** The fake's folder, and Node's for its shim. The fake's is first: npm's shims, a real engine's among them, can be in Node's. */
const withNode = (): NodeJS.ProcessEnv => environment(dir, dirname(process.execPath))

/** Whether [engine] is signed in, asked by this process. */
async function ask(engine: Engine, env = withNode()): Promise<boolean | null> {
  const start = (options: EngineStart) => {
    try {
      const started = startEngine(options)
      appendFileSync(at('runner'), `${started.pid}\n`)
      return started
    } catch (error) {
      thrown.push(error)
      throw error
    }
  }
  return (await engineAccount(engine, { home: dir, env, lastUsed: false, start })).signedIn
}

/** Asks Claude's fake from a process of its own, which then waits until `endAsker`. */
function askElsewhere(): void {
  const script = `
    const { appendFileSync } = await import('node:fs')
    const { engineAccount } = await import(${JSON.stringify(ACCOUNT)})
    const { startEngine } = await import(${JSON.stringify(PROCESS)})
    const start = (options) => {
      const started = startEngine(options)
      appendFileSync(${JSON.stringify(at('runner'))}, started.pid + '\\n')
      return started
    }
    setTimeout(() => {}, 60_000)
    await engineAccount('claude', { home: ${JSON.stringify(dir)}, env: { ...process.env }, lastUsed: false, start })
  `
  const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], {
    cwd: CLI, env: withNode(), stdio: ['ignore', 'ignore', 'inherit'], windowsHide: true,
  })
  const ended = new Promise((resolve) => { child.once('exit', (code, signal) => resolve(code ?? signal)) })
  endAsker = () => {
    // TerminateProcess, as any signal is on Windows.
    child.kill()
    return ended
  }
}

describe.runIf(process.platform === 'win32')('the sign-in status read on real Windows', { timeout: 60_000 }, () => {
  beforeEach(async () => {
    dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'engine-account-')))
    thrown = []
    over = new Set()
    endAsker = async () => null
    // A person's own engine is named by neither. Empty, so no file of Harness's environment fills them.
    for (const name of ['CLAUDE_PATH', 'CODEX_PATH']) vi.stubEnv(name, '')
    // Where Windows has the home folder: the module below reads it as it loads.
    vi.stubEnv('USERPROFILE', dir)
    // How many run is the module's own state, so each case has a module of its own.
    vi.resetModules()
    ;({ engineAccount } = await import('../engineAccount.js'))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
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
        if (pids('exited').includes(pid)) continue
        ended.add(pid)
        try { process.kill(pid, 'SIGKILL') } catch { /* gone */ }
      }
      expect(left).toEqual([])
    })
    await removeRoot(dir)
  }, 30_000)

  it('answers through the runner once the JSON is whole, and both go on', async () => {
    install('claude', { prints: YES })
    const signedIn = ask('claude')
    const both = await started()
    expect(await signedIn).toBe(true)
    expect(noted('done')).toBeNull()
    expect(running()).toEqual(both)
    go()
    await done()
    await gone()
  })

  it('nothing is ended at 5 s', async () => {
    install('claude', { prints: '{"loggedIn":tr' })
    const signedIn = ask('claude')
    const both = await started()
    await advance(5_000)
    expect(await signedIn).toBeNull()
    expect(running()).toEqual(both)
    go()
    await done()
    await gone()
  })

  it.each([[0, true], [1, false]])('Codex\'s exit code comes back through the runner: %s is %s', async (exits, expected) => {
    install('codex', { exits })
    const signedIn = ask('codex')
    await started()
    expect(await signedIn).toBe(expected)
    await gone()
  })

  it('one that stays is left, and says so', async () => {
    install('claude', { prints: YES })
    const signedIn = ask('claude')
    const [runner, fake] = await started()
    expect(await signedIn).toBe(true)
    await advance(60_000)
    expect(log).toEqual([`[account] claude status left running · pid ${runner}`])
    expect(running()).toEqual([runner, fake])
    go()
    await soon(() => expect(log.slice(1)).toEqual([`[account] claude status ended · pid ${runner}`]))
    expect(noted('done')).toBe('done')
    await gone()
  })

  it('Codex\'s still running a minute after its answer is ended with its runner, and said once', async () => {
    install('codex', {})
    const signedIn = ask('codex')
    const both = await started()
    await advance(5_000)
    expect(await signedIn).toBeNull()
    await advance(59_999)
    expect(running()).toEqual(both)
    expect(log).toEqual([])
    await advance(1)
    // The runner's job ends the fake with it.
    await gone()
    await soon(() => expect(log).toEqual([`[account] codex status ended by harness · pid ${both[0]}`]))
  })

  it('goes on when the process that asked is ended', async () => {
    install('claude', { prints: YES })
    askElsewhere()
    const both = await started()
    expect(await endAsker()).toBe('SIGTERM')
    expect(running()).toEqual(both)
    go()
    await done()
    await gone()
  })

  it('an environment copy that spells it Path finds it', async () => {
    install('claude', { prints: YES, exits: 0 })
    const env = withNode()
    expect(Object.keys(env)).not.toContain('PATH')
    const signedIn = ask('claude', env)
    await started()
    expect(await signedIn).toBe(true)
    await gone()
  })

  // Without Node's own folder in these two: npm's shims can be there, a real Claude Code's among them.
  it('no claude is unknown', async () => {
    expect(await ask('claude', environment(dir))).toBeNull()
    expect(thrown).toEqual([expect.objectContaining({ code: 'ENOENT' })])
    expect(noted('runner')).toBeNull()
  })

  it('a claude.cmd that is no shim is unknown', async () => {
    writeFileSync(at('claude.cmd'), '@echo off\r\nstart other %*\r\n')
    expect(await ask('claude', environment(dir))).toBeNull()
    expect(thrown).toEqual([expect.any(WindowsProgramRefused)])
    expect(noted('runner')).toBeNull()
  })
})

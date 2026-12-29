/**
 * The sign-in status read on real processes: nothing of Harness's ends one, but Codex's still running a minute after its
 * answer (#5995), and one goes on whatever becomes of the process that asked. The real engines are never run: a fake is a
 * Node script in a throwaway folder, that folder the whole search path, and it ends by itself. engineAccount.spec.ts has the
 * rest, on both ends of a fake's output. The clock of these cases is faked: 5 s and a minute are moved past.
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { writeExecutable } from '../testing/executableFixture.js'
import { alive, commandLines } from '../testing/spawnedRuns.js'

// A person's own engine is named by neither. Empty, so no file of Harness's environment fills them as a module loads it.
vi.hoisted(() => { process.env.CLAUDE_PATH = process.env.CODEX_PATH = '' })

type Engine = 'claude' | 'codex'

const CLI = fileURLToPath(new URL('../..', import.meta.url))
const SOURCE = new URL('./engineAccount.ts', import.meta.url).href
/** Taken before the clock is faked: a real process is waited for in real time, where vi.waitFor would move the faked one. */
const realTimeout = setTimeout, realNow = performance.now.bind(performance)

/** What it prints as it starts. */
const PRINTS = { answers: '{"loggedIn":true}', half: '{"loggedIn":tr', silent: '', forks: '', floods: '', dies: '' }
type Mode = keyof typeof PRINTS

/** Its pid comes after what it prints as it starts, and after the pid of what `forks` starts in its group, which waits a
 *  minute. Then [mode] `floods` writes on until it has written 1 MiB, waiting while its pipe is full, and ends; `dies` is
 *  ended by a signal; the others end once the file `go` is there. */
const program = (dir: string, mode: Mode): string => `#!${process.execPath}
const { appendFileSync, existsSync, writeFileSync, writeSync } = require('node:fs')
const at = (name) => ${JSON.stringify(dir)} + '/' + name
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, () => appendFileSync(at('signals'), signal + ' '))
const noteEnd = (code) => writeFileSync(at('exited'), 'code ' + code)
process.on('exit', noteEnd)
setTimeout(() => process.exit(1), 60000)
const prints = ${JSON.stringify(PRINTS[mode])}
if (prints) writeSync(1, prints)
if (${JSON.stringify(mode)} === 'forks') {
  const child = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)', ${JSON.stringify(dir)}], { stdio: 'ignore' })
  writeFileSync(at('child'), String(child.pid))
}
appendFileSync(at('pid'), process.pid + '\\n')
if (${JSON.stringify(mode)} === 'floods') {
  for (let part = 0; part < 1024; part++) writeSync(1, ' '.repeat(1024))
  process.exit(0)
}
if (${JSON.stringify(mode)} === 'dies') {
  noteEnd('none')
  process.kill(process.pid, 'SIGKILL')
}
setInterval(() => {
  if (!existsSync(at('go'))) return
  writeFileSync(at('done'), 'done')
  process.exit(0)
}, 20)
`

// Windows has its own (windows/engineAccount.windows.real.spec.ts).
describe.skipIf(process.platform === 'win32')('the status command on real processes', () => {
  let dir = ''
  let engineAccount: typeof import('./engineAccount.js').engineAccount
  let log: string[]
  const at = (name: string): string => join(dir, name)
  const noted = (name: string): string | null => {
    try { return readFileSync(at(name), 'utf8') } catch { return null }
  }
  const soon = async (check: () => void): Promise<void> => {
    for (const until = realNow() + 20_000; ;) {
      try { return check() } catch (error) { if (realNow() > until) throw error }
      await new Promise((resolve) => { realTimeout(resolve, 20) })
    }
  }
  const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms)
  const go = (): void => writeFileSync(at('go'), '')
  const done = (): Promise<void> => soon(() => expect(noted('done')).toBe('done'))
  /** The fake as [engine], which the search path has and nothing else. */
  const install = (engine: Engine, mode: Mode): void => writeExecutable(at(engine), program(dir, mode))
  /** The pid of the fake, once it notes the signals it gets and has printed what it starts with. */
  const started = async (): Promise<number> => {
    await soon(() => expect(noted('pid')).toMatch(/^\d+\n$/))
    return Number(noted('pid'))
  }
  /** Asks of a fake in [mode], and has started it: its pid is what the cleanup needs. */
  async function ask(engine: Engine, mode: Mode): Promise<{ pid: number; signedIn: Promise<boolean | null> }> {
    install(engine, mode)
    const signedIn = engineAccount(engine, { home: dir, env: { PATH: dir }, lastUsed: false }).then((account) => account.signedIn)
    return { pid: await started(), signedIn }
  }
  /** A process that asks of the `answers` fake and then does [then] with what it was told, `signedIn` (a promise). It leads a
   *  group of its own, as a command in a terminal does. `ended` is its exit code, or the signal that ended it. Its clock is
   *  real and four times as slow, so no slow machine reaches the 5 s, and each timer keeps it running or not as it would. */
  function starter(then: string): { pid: number; ended: Promise<unknown> } {
    install('claude', 'answers')
    const script = `
      const { writeFileSync } = await import('node:fs')
      const real = setTimeout
      globalThis.setTimeout = (run, ms) => real(run, ms * 4)
      const { engineAccount } = await import(${JSON.stringify(SOURCE)})
      const signedIn = engineAccount('claude', { home: ${JSON.stringify(dir)}, env: { PATH: ${JSON.stringify(dir)} }, lastUsed: false }).then((account) => account.signedIn)
      ${then}
    `
    const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], { cwd: CLI, stdio: ['ignore', 'ignore', 'inherit'], detached: true })
    onTestFinished(() => { child.kill('SIGKILL') })
    return { pid: child.pid!, ended: new Promise((resolve) => { child.once('exit', (code, signal) => resolve(code ?? signal)) }) }
  }

  beforeEach(async () => {
    dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'engine-account-')))
    // How many run is the module's own state, so each case has a module of its own.
    vi.resetModules()
    ;({ engineAccount } = await import('./engineAccount.js'))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    log = []
    vi.spyOn(console, 'log').mockImplementation((line: unknown) => { log.push(String(line)) })
  })
  afterEach(async () => {
    vi.restoreAllMocks()
    vi.useRealTimers()
    const pid = Number(noted('pid'))
    // Never one that noted its end, nor one a signal ended before it could: its pid may be another process's by now.
    if (pid && noted('exited') === null && commandLines([pid]).get(pid)?.includes(dir)) {
      try { process.kill(pid, 'SIGKILL') } catch { /* gone */ }
      await soon(() => expect(alive(pid)).toBe(false))
    }
    rmSync(dir, { recursive: true, force: true })
  })

  it('answers once the JSON is whole, and the process goes on', async () => {
    const { pid, signedIn } = await ask('claude', 'answers')
    expect(await signedIn).toBe(true)
    expect(noted('done')).toBeNull()
    expect(alive(pid)).toBe(true)
    go()
    await done()
    expect(noted('signals')).toBeNull()
  })

  it.each<[Engine, Mode]>([['claude', 'half'], ['claude', 'silent'], ['codex', 'silent']])('gets no signal at 5 s, and goes on: %s, %s', async (engine, mode) => {
    const { pid, signedIn } = await ask(engine, mode)
    await advance(5_000)
    expect(await signedIn).toBeNull()
    expect(alive(pid)).toBe(true)
    go()
    await done()
    expect(noted('signals')).toBeNull()
  })

  it.each<[string, (pid: number) => void, string]>([
    ['SIGKILLed', (pid) => { process.kill(pid, 'SIGKILL') }, 'SIGKILL'],
    ['SIGINTed with its group', (pid) => { process.kill(-pid, 'SIGINT') }, 'SIGINT'],
    ['SIGHUPed with its group', (pid) => { process.kill(-pid, 'SIGHUP') }, 'SIGHUP'],
  ])('goes on when the process that asked is %s', async (_, end, as) => {
    const { pid, ended } = starter('setTimeout(() => {}, 60_000)')
    await started()
    end(pid)
    expect(await ended).toBe(as)
    go()
    await done()
    expect(noted('signals')).toBeNull()
  })

  it('a process that only asks gets its answer and ends, and the engine goes on', async () => {
    const { ended } = starter(`writeFileSync(${JSON.stringify(at('answer'))}, String(await signedIn))`)
    const pid = await started()
    expect(await ended).toBe(0)
    expect(noted('answer')).toBe('true')
    expect(alive(pid)).toBe(true)
    expect(noted('done')).toBeNull()
    go()
    await done()
    expect(noted('signals')).toBeNull()
  })

  it('one that stays is left, and says so', async () => {
    const { pid, signedIn } = await ask('claude', 'answers')
    expect(await signedIn).toBe(true)
    await advance(60_000)
    expect(log).toEqual([`[account] claude status left running · pid ${pid}`])
    expect(alive(pid)).toBe(true)
    expect(noted('signals')).toBeNull()
    process.kill(pid, 'SIGKILL')
    await soon(() => expect(log.slice(1)).toEqual([`[account] claude status ended · pid ${pid}`]))
    // Killed, it noted no end: its pid may be another process's by the cleanup.
    rmSync(at('pid'))
  })

  it('Codex\'s still running a minute after its answer is ended with its group: TERM, then KILL', async () => {
    const { pid, signedIn } = await ask('codex', 'forks')
    const child = Number(noted('child'))
    onTestFinished(() => { if (commandLines([child]).get(child)?.includes(dir)) process.kill(child, 'SIGKILL') })
    await advance(5_000)
    expect(await signedIn).toBeNull()
    await advance(59_999)
    expect([alive(pid), alive(child)]).toEqual([true, true])
    await advance(1)
    // The TERM reaches its group: what it started goes, and the fake notes it and stays.
    await soon(() => expect(alive(child)).toBe(false))
    await soon(() => expect(noted('signals')).toBe('SIGTERM '))
    expect(alive(pid)).toBe(true)
    expect(log).toEqual([])
    await advance(5_000)
    await soon(() => expect(log).toEqual([`[account] codex status ended by Harness · pid ${pid}`]))
    expect(alive(pid)).toBe(false)
    // Killed, it noted no end: its pid may be another process's by the cleanup.
    rmSync(at('pid'))
  })

  it('a full pipe does not hold it', async () => {
    const { signedIn } = await ask('claude', 'floods')
    expect(await signedIn).toBeNull()
    await soon(() => expect(noted('exited')).toBe('code 0'))
    expect(noted('signals')).toBeNull()
  })

  it('one that a signal ends is unknown', async () => {
    const { signedIn } = await ask('codex', 'dies')
    expect(await signedIn).toBeNull()
  })
})

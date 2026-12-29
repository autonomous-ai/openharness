/**
 * The provider move on real processes: nothing of Harness's ends its Codex, and it goes by itself whatever becomes of the
 * process that asked. The real Codex is never run: a fake is a Node script in a throwaway folder, that folder the whole
 * search path, and it ends by itself. providerMove.spec.ts has the rest, on both ends of a fake's pipes. The clock of these
 * cases is faked: 10 s and 30 s are moved past.
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { writeExecutable } from '../../testing/executableFixture.js'
import { alive, commandLines } from '../../testing/spawnedRuns.js'

// A person's own engine is named by neither. Empty, so no file of Harness's environment fills them as a module loads it.
vi.hoisted(() => { process.env.HARNESS_ENV_FILE = process.env.DOTENV_CONFIG_PATH = process.env.CLAUDE_PATH = process.env.CODEX_PATH = '' })

const CLI = fileURLToPath(new URL('../../..', import.meta.url))
const SOURCE = new URL('./providerMove.ts', import.meta.url).href
/** Taken before the clock is faked: a real process is waited for in real time, where vi.waitFor would move the faked one. */
const realTimeout = setTimeout, realNow = performance.now.bind(performance)

/** The two a move starts: `codex app-server` and `codex debug models`. Each notes under its own name. */
type Role = 'server' | 'catalog'
const ROLES: Role[] = ['server', 'catalog']
interface Behavior { forks: 'works' | 'refused'; answers: boolean; catalogEnds: boolean }

/** The server answers as Codex does, or nothing without [answers], and ends once its input has and its `go` is there. The
 *  catalog's read prints its catalog and ends, or without [catalogEnds] does neither before its `go` is there. */
const program = (dir: string, { forks, answers, catalogEnds }: Behavior): string => `#!${process.execPath}
const { appendFileSync, existsSync, writeFileSync, writeSync } = require('node:fs')
const role = process.argv[2] === 'debug' ? 'catalog' : 'server'
const at = (name) => ${JSON.stringify(dir)} + '/' + role + '-' + name
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, () => appendFileSync(at('signals'), signal + ' '))
process.on('exit', (code) => writeFileSync(at('exited'), 'code ' + code))
setTimeout(() => process.exit(1), 60000)
const endsOnceTold = () => setInterval(() => { if (existsSync(at('go'))) process.exit(0) }, 20)
const say = (message) => writeSync(1, JSON.stringify(message) + '\\n')
if (role === 'catalog') {
  if (${catalogEnds}) {
    say({ models: [{ slug: 'own-model', base_instructions: 'OWN' }] })
    process.exit(0)
  }
  endsOnceTold()
} else {
  const results = { initialize: {}, 'model/list': { data: [{ model: 'own-model', isDefault: true }] }, 'thread/fork': { thread: { id: 'new-thread' } } }
  require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
    const { id, method } = JSON.parse(line)
    if (id === undefined || !${answers}) return
    if (method === 'thread/fork' && ${forks === 'refused'}) say({ id, error: { message: 'no such thread' } })
    else say({ id, result: results[method] })
  })
  process.stdin.on('end', () => {
    writeFileSync(at('eof'), 'eof')
    endsOnceTold()
  })
}
appendFileSync(at('pid'), process.pid + '\\n')
`

// Windows has its own (lib/windows/providerMove.windows.real.spec.ts).
describe.skipIf(process.platform === 'win32')('the provider move on real processes', () => {
  let dir = ''
  let moveCodexConversation: typeof import('./providerMove.js').moveCodexConversation
  const at = (name: string): string => join(dir, name)
  const noted = (role: Role, name: string): string | null => {
    try { return readFileSync(at(`${role}-${name}`), 'utf8') } catch { return null }
  }
  const soon = async (check: () => void): Promise<void> => {
    for (const until = realNow() + 20_000; ;) {
      try { return check() } catch (error) { if (realNow() > until) throw error }
      await new Promise((resolve) => { realTimeout(resolve, 20) })
    }
  }
  const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms)
  const install = (behavior: Partial<Behavior>): void =>
    writeExecutable(at('codex'), program(dir, { forks: 'works', answers: true, catalogEnds: true, ...behavior }))
  /** A move of a fake with [behavior], and what it has come to so far. */
  function move(toGrid: boolean, behavior: Partial<Behavior> = {}): { id?: string; error?: string } {
    install(behavior)
    const come: { id?: string; error?: string } = {}
    moveCodexConversation({ sessionId: 'source', toGrid, args: [], argv: (args) => ['codex', ...args], env: { PATH: dir } })
      .then((id) => { come.id = id }, (error: Error) => { come.error = error.message })
    return come
  }
  /** Its pid, once it notes the signals it gets. */
  const started = async (role: Role): Promise<number> => {
    await soon(() => expect(noted(role, 'pid')).toMatch(/^\d+\n$/))
    return Number(noted(role, 'pid'))
  }
  const inputEnded = (): Promise<void> => soon(() => expect({ eof: noted('server', 'eof'), signals: noted('server', 'signals') }).toEqual({ eof: 'eof', signals: null }))
  /** It is told to go, and has ended by itself, with no signal. */
  async function goes(role: Role): Promise<void> {
    writeFileSync(at(`${role}-go`), '')
    await soon(() => expect(noted(role, 'exited')).toBe('code 0'))
    expect(noted(role, 'signals')).toBeNull()
  }
  /** A process that moves a conversation and then does [then] with `moved` (a promise). It leads a group of its own, as a
   *  command in a terminal does. `ended` is its exit code, or the signal that ended it. Its clock is real and four times as
   *  slow, so no slow machine reaches a bound, and each timer keeps it running or not as it would. */
  function starter(toGrid: boolean, then: string): { pid: number; ended: Promise<unknown> } {
    const script = `
      const { writeFileSync } = await import('node:fs')
      const real = setTimeout
      globalThis.setTimeout = (run, ms) => real(run, ms * 4)
      const { moveCodexConversation } = await import(${JSON.stringify(SOURCE)})
      const moved = moveCodexConversation({ sessionId: 'source', toGrid: ${toGrid}, args: [], argv: (args) => ['codex', ...args], env: { PATH: ${JSON.stringify(dir)} } })
      ${then}
    `
    const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], { cwd: CLI, stdio: ['ignore', 'ignore', 'inherit'], detached: true })
    const ended = new Promise((resolve) => { child.once('exit', (code, signal) => resolve(code ?? signal)) })
    onTestFinished(async () => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
      await ended
    })
    return { pid: child.pid!, ended }
  }

  beforeEach(async () => {
    dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'provider-move-')))
    vi.stubEnv('PATH', dir)
    // Which are left is the module's own state, so each case has a module of its own.
    vi.resetModules()
    ;({ moveCodexConversation } = await import('./providerMove.js'))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    vi.spyOn(console, 'log').mockImplementation(() => {})
  })
  afterEach(async () => {
    vi.restoreAllMocks()
    vi.useRealTimers()
    vi.unstubAllEnvs()
    for (const role of ROLES) {
      const pid = Number(noted(role, 'pid'))
      // Never one that noted its end: its pid may be another process's by now.
      if (!pid || noted(role, 'exited') !== null || !commandLines([pid]).get(pid)?.includes(dir)) continue
      try { process.kill(pid, 'SIGKILL') } catch { /* gone */ }
      await soon(() => expect(alive(pid)).toBe(false))
    }
    rmSync(dir, { recursive: true, force: true })
  })

  it('answers only once its server has ended, with no signal', async () => {
    const moved = move(false)
    const pid = await started('server')
    await inputEnded()
    expect(moved).toEqual({})
    expect(alive(pid)).toBe(true)
    await goes('server')
    await soon(() => expect(moved).toEqual({ id: 'new-thread' }))
    expect(noted('catalog', 'exited')).toBe('code 0')
    expect(noted('catalog', 'signals')).toBeNull()
  })

  it('nothing is ended at 10 s', async () => {
    const moved = move(true)
    const pid = await started('server')
    await inputEnded()
    await advance(10_000)
    expect(moved).toEqual({ error: 'Codex did not end after the fork' })
    expect(alive(pid)).toBe(true)
    await goes('server')
  })

  it('nothing is ended at 30 s without an answer', async () => {
    const moved = move(true, { answers: false })
    const pid = await started('server')
    await advance(30_000)
    expect(moved).toEqual({ error: 'Codex did not answer initialize' })
    await inputEnded()
    expect(alive(pid)).toBe(true)
    await goes('server')
  })

  it('nothing is ended by a refused fork', async () => {
    const moved = move(true, { forks: 'refused' })
    const pid = await started('server')
    await inputEnded()
    expect(moved).toEqual({ error: 'no such thread' })
    expect(alive(pid)).toBe(true)
    await goes('server')
  })

  it('nor is the catalog\'s read at 30 s, and the move goes on', async () => {
    const moved = move(false, { catalogEnds: false })
    const pid = await started('catalog')
    await advance(30_000)
    await inputEnded()
    expect(alive(pid)).toBe(true)
    await goes('server')
    await soon(() => expect(moved).toEqual({ id: 'new-thread' }))
    expect(alive(pid)).toBe(true)
    await goes('catalog')
  })

  describe.each<[string, (pid: number) => void, string]>([
    ['SIGKILLed', (pid) => { process.kill(pid, 'SIGKILL') }, 'SIGKILL'],
    ['SIGINTed with its group', (pid) => { process.kill(-pid, 'SIGINT') }, 'SIGINT'],
    ['SIGHUPed with its group', (pid) => { process.kill(-pid, 'SIGHUP') }, 'SIGHUP'],
  ])('goes by itself when the process that asked is %s', (_, end, as) => {
    it('the server', async () => {
      install({ answers: false })
      const { pid, ended } = starter(true, 'await moved')
      await started('server')
      end(pid)
      expect(await ended).toBe(as)
      await inputEnded()
      await goes('server')
    })

    it('the catalog\'s read', async () => {
      install({ catalogEnds: false })
      const { pid, ended } = starter(false, 'await moved')
      await started('catalog')
      end(pid)
      expect(await ended).toBe(as)
      await inputEnded()
      await goes('catalog')
      await goes('server')
    })
  })

  it('a process that only moves has its answer and ends', async () => {
    install({})
    const { pid, ended } = starter(false, `writeFileSync(${JSON.stringify(at('answer'))}, await moved)`)
    await started('server')
    await inputEnded()
    expect(alive(pid)).toBe(true)
    await goes('server')
    expect(await ended).toBe(0)
    expect(readFileSync(at('answer'), 'utf8')).toBe('new-thread')
  })
})

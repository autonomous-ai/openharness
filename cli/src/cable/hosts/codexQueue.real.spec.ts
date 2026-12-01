/**
 * `codex queue` on real processes: nothing of Harness's ends one, and one goes on whatever becomes of the process that
 * sent. The real Codex is never run: a fake is a Node script in a throwaway folder, that folder the whole search path, and
 * it ends by itself. codexQueue.spec.ts has the rest, with a fake start. The clock of these cases is faked: 10 s are moved
 * past.
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { codexQueueDeps, createCodexQueue, type CodexQueueResult } from './codexQueue.js'
import { writeExecutable } from '../../testing/executableFixture.js'
import { alive, commandLines } from '../../testing/spawnedRuns.js'

// A person's own engine is named by neither. Empty, so no file of Harness's environment fills them as a module loads it.
vi.hoisted(() => { process.env.HARNESS_ENV_FILE = process.env.DOTENV_CONFIG_PATH = process.env.CLAUDE_PATH = process.env.CODEX_PATH = '' })

const CLI = fileURLToPath(new URL('../../..', import.meta.url))
const SOURCE = new URL('./codexQueue.ts', import.meta.url).href
const THREAD = '01a1de76-a3b7-7270-b39e-1245893274c1'
/** Taken before the clock is faked: a real process is waited for in real time, where vi.waitFor would move the faked one. */
const realTimeout = setTimeout, realNow = performance.now.bind(performance)

type Mode = 'waits' | 'floods'

/** It notes what it was given and its pid. Then [mode] `floods` writes 2 MiB to each of its outputs and ends; `waits` ends
 *  once the file `go` is there. */
const program = (dir: string, mode: Mode): string => `#!${process.execPath}
const { appendFileSync, existsSync, writeFileSync, writeSync } = require('node:fs')
const at = (name) => ${JSON.stringify(dir)} + '/' + name
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, () => appendFileSync(at('signals'), signal + ' '))
process.on('exit', (code) => writeFileSync(at('exited-' + process.pid), 'code ' + code))
setTimeout(() => process.exit(1), 60000)
writeFileSync(at('args'), JSON.stringify(process.argv.slice(2)))
process.stdin.on('end', () => writeFileSync(at('eof'), 'eof')).resume()
appendFileSync(at('pid'), process.pid + '\\n')
if (${JSON.stringify(mode)} === 'floods') {
  for (let part = 0; part < 2048; part++) for (const out of [1, 2]) writeSync(out, ' '.repeat(1024))
  process.exit(0)
}
setInterval(() => { if (existsSync(at('go'))) process.exit(0) }, 20)
`

// Windows has its own (lib/windows/codexQueue.windows.real.spec.ts).
describe.skipIf(process.platform === 'win32')('codex queue on real processes', () => {
  let dir = ''
  const at = (name: string): string => join(dir, name)
  const noted = (name: string): string | null => {
    try { return readFileSync(at(name), 'utf8') } catch { return null }
  }
  const soon = async (check: () => unknown): Promise<void> => {
    for (const until = realNow() + 20_000; ;) {
      try {
        await check()
        return
      } catch (error) { if (realNow() > until) throw error }
      await new Promise((resolve) => { realTimeout(resolve, 20) })
    }
  }
  const install = (mode: Mode): void => writeExecutable(at('codex'), program(dir, mode))
  /** One daemon's queue, whose codex is the fake. Its login shell is never read. */
  const queueOf = () => createCodexQueue({
    ...codexQueueDeps(), binary: () => at('codex'), appBinary: () => null, parentEnv: () => ({ PATH: dir }), readLoginShell: () => {}, cwd: dir,
  })
  /** The pid of the fake, once it notes the signals it gets. */
  const started = async (): Promise<number> => {
    await soon(() => expect(noted('pid')).toMatch(/^\d+\n$/))
    return Number(noted('pid'))
  }
  /** It is told to go, and has ended by itself, with no signal. */
  async function goes(pid: number): Promise<void> {
    writeFileSync(at('go'), '')
    await soon(() => expect(noted(`exited-${pid}`)).toBe('code 0'))
    expect(noted('signals')).toBeNull()
  }
  /** A process that sends and then does [then] with `sent` (a promise). It leads a group of its own, as a command in a
   *  terminal does. `ended` is its exit code, or the signal that ended it. Its clock is real and [slower] times as slow, and
   *  each timer keeps it running or not as it would. */
  function starter(then: string, slower: number): { pid: number; ended: Promise<unknown> } {
    const script = `
      const { writeFileSync } = await import('node:fs')
      const real = setTimeout
      globalThis.setTimeout = (run, ms) => real(run, ms * ${slower})
      const { codexQueueDeps, createCodexQueue } = await import(${JSON.stringify(SOURCE)})
      const dir = ${JSON.stringify(dir)}
      const queue = createCodexQueue({
        ...codexQueueDeps(), binary: () => dir + '/codex', appBinary: () => null, parentEnv: () => ({ PATH: dir }), readLoginShell: () => {}, cwd: dir,
      })
      const sent = queue.send(${JSON.stringify(THREAD)}, 'hi', false, dir).then(({ outcome }) => outcome)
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

  beforeEach(() => {
    dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'codex-queue-real-')))
    vi.stubEnv('PATH', dir)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'] })
    vi.spyOn(console, 'log').mockImplementation(() => {})
  })
  afterEach(async () => {
    vi.restoreAllMocks()
    vi.useRealTimers()
    vi.unstubAllEnvs()
    for (const pid of (noted('pid') ?? '').split('\n').filter(Boolean).map(Number)) {
      // Never one that noted its end: its pid may be another process's by now.
      if (noted(`exited-${pid}`) !== null || !commandLines([pid]).get(pid)?.includes(dir)) continue
      try { process.kill(pid, 'SIGKILL') } catch { /* gone */ }
      await soon(() => expect(alive(pid)).toBe(false))
    }
    rmSync(dir, { recursive: true, force: true })
  })

  it('goes on past 10 s, with no signal', async () => {
    install('waits')
    const queue = queueOf()
    const send = (text: string): Promise<CodexQueueResult> => queue.send(THREAD, text, false, dir)
    const first = send('one')
    const pid = await started()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await first).toEqual({ outcome: 'timeout' })
    expect(alive(pid)).toBe(true)
    await soon(() => expect(noted('eof')).toBe('eof'))
    expect(JSON.parse(noted('args')!)).toEqual(['queue', '--thread', THREAD, '--message=one'])
    expect(await send('two')).toEqual({ outcome: 'busy' })
    await goes(pid)
    // Busy until its end is heard here, and one that starts then ends at once.
    await soon(async () => expect(await send('three')).toEqual({ outcome: 'queued' }))
    expect(noted('signals')).toBeNull()
  })

  it('what it prints does not end it', async () => {
    install('floods')
    expect(await queueOf().send(THREAD, 'hi', false, dir)).toEqual({ outcome: 'queued' })
    expect(noted('signals')).toBeNull()
  })

  it.each<[string, (pid: number) => void, string]>([
    ['SIGKILLed', (pid) => { process.kill(pid, 'SIGKILL') }, 'SIGKILL'],
    ['SIGINTed with its group', (pid) => { process.kill(-pid, 'SIGINT') }, 'SIGINT'],
    ['SIGHUPed with its group', (pid) => { process.kill(-pid, 'SIGHUP') }, 'SIGHUP'],
  ])('goes on when the process that asked is %s', async (_, end, as) => {
    install('waits')
    const { pid, ended } = starter('await sent', 4)
    const codex = await started()
    end(pid)
    expect(await ended).toBe(as)
    await goes(codex)
  })

  it('a process that only sends has its answer and ends', async () => {
    install('waits')
    // Its 10 s are 1 s.
    const { ended } = starter(`writeFileSync(${JSON.stringify(at('outcome'))}, await sent)`, 0.1)
    const codex = await started()
    expect(await ended).toBe(0)
    expect(noted('outcome')).toBe('timeout')
    expect(alive(codex)).toBe(true)
    await goes(codex)
  })
})

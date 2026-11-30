/**
 * An engine's command goes on to its own end whatever becomes of the process that ran it, with the real start
 * (engineProcess.ts) and the real record (engineRuns.ts), on real processes. The engine is a fake, which notes each signal
 * that reaches it and its end (testing/fakeEngineProgram.ts): the real ones are never run. Windows' way of starting one runs
 * on macOS and Linux too; on Windows itself it is windows/engineCommand.windows.real.spec.ts that runs.
 */
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeEngineProgram, type FakeEngineProgram } from '../testing/fakeEngineProgram.js'
import { alive } from '../testing/spawnedRuns.js'
import { engineRunner, type EngineAnswer } from './engineCommand.js'
import { engineRuns, type RunningCommand } from './engineRuns.js'

const SOURCE = new URL('./engineCommand.ts', import.meta.url).href
const RECORD = new URL('./engineRuns.ts', import.meta.url).href
const LOADER = new URL('../../node_modules/tsx/dist/loader.mjs', import.meta.url).href
const PLATFORMS: NodeJS.Platform[] = [process.platform, 'win32']
const NONE = { code: null, stdout: '', stderr: '' }
const BOUND = 1000
const LIMIT_MS = 300
const MINUTE = 60_000
/** In a process of the test's: it ends once the process that started it has gone, or lets it. */
const ENDS_WITH_ITS_INPUT = "process.stdin.once('end', () => process.exit(0)).resume()"

let dir = ''
let dataDir = ''
let temp = ''
let fake: FakeEngineProgram
let lines: string[] = []
let toEnd: Array<() => unknown> = []
const at = (name: string): string => join(dir, name)
const folder = (name: string): string => { mkdirSync(at(name)); return at(name) }
const record = (): unknown[] => JSON.parse(readFileSync(join(dataDir, 'engine-runs.json'), 'utf8')) as unknown[]
const runs = () => engineRuns(dataDir, (line) => { lines.push(line) })
/** What [look] says, once it says something. */
async function soon<T>(look: () => T | null | Promise<T | null>): Promise<T> {
  for (const giveUp = Date.now() + 20_000; ;) {
    const seen = await look()
    if (seen) return seen
    if (Date.now() > giveUp) throw new Error(`not in time: ${look}`)
    await sleep(20)
  }
}

/** A fake in a folder of its own, gone by the test's end. */
function engine(name: string): FakeEngineProgram {
  const made = fakeEngineProgram(folder(name))
  toEnd.push(() => made.cleanup())
  return made
}

interface Harness {
  pid: number
  closeInput(): void
  /** The first line it said. */
  said(): Promise<unknown>
  /** Its exit code, or the signal that ended it; null while it runs. */
  status(): number | string | null
}

const args = (script: string): string[] => ['--import', LOADER, '--input-type=module', '-e', `
  import { writeSync } from 'node:fs'
  const { engineRunner, notOver } = await import(${JSON.stringify(SOURCE)})
  const { engineRuns } = await import(${JSON.stringify(RECORD)})
  const say = (what) => writeSync(1, JSON.stringify(what) + '\\n')
  ${script}
`]

/** A process of Harness's that runs [script], leading a group of its own, as a command in a terminal does. */
function harness(script: string): Harness {
  const child = spawn(process.execPath, args(script), { detached: true, stdio: ['pipe', 'pipe', 'inherit'] })
  toEnd.push(() => { child.kill('SIGKILL') })
  let [text, closed] = ['', false]
  child.stdout.setEncoding('utf8').on('data', (data: string) => { text += data })
  child.once('close', () => { closed = true })
  return {
    pid: child.pid!,
    closeInput: () => { child.stdin.end() },
    said: () => soon(() => {
      if (text.includes('\n')) return JSON.parse(text.split('\n')[0]!) as unknown
      if (closed) throw new Error('it ended, and said nothing')
      return null
    }),
    status: () => child.exitCode ?? child.signalCode,
  }
}

/** A script's call that runs the fake. */
const call = (platform: NodeJS.Platform, words: string[], timeMs: number): string =>
  `await engineRunner(${JSON.stringify({ engine: 'codex', bin: fake.bin, maxBytes: BOUND, platform })})(${JSON.stringify(words)}, ${timeMs})`
/** The same from this process. */
const next = (platform: NodeJS.Platform, waitMs?: number): Promise<EngineAnswer> =>
  engineRunner({ engine: 'codex', bin: fake.bin, maxBytes: BOUND, platform, dataDir, log: (line) => { lines.push(line) } })(['plugin', 'list'], 20_000, waitMs)

/** The command [starter] started, once it runs and is whole in the record. */
async function started(starter: Harness): Promise<RunningCommand> {
  const running = await soon(async () => {
    if (starter.status() !== null) throw new Error(`its starter has ended: ${starter.status()}`)
    const [command] = await runs().running()
    return command?.pid ? command : null
  })
  await fake.pid()
  return running
}

/** Its starter gone, [command] ends by itself, with no signal, all it had written; the next call finds it gone, and runs. */
async function endsByItself(platform: NodeJS.Platform, command: RunningCommand): Promise<void> {
  const pid = await fake.pid()
  expect(alive(pid)).toBe(true)
  // As Windows, it is the Node between the two, which lives as long as the fake.
  expect(command.pid === pid).toBe(platform !== 'win32')
  fake.go()
  expect(await fake.ended()).toBe('wrote it all')
  await soon(async () => (await runs().running()).length === 0)
  expect(record()).toHaveLength(1)
  expect(await next(platform)).toMatchObject({ code: 3 })
  expect(lines).toEqual([`[engine] codex ${command.words} ended after 1 minute · pid ${command.pid}`])
  nothingLeft()
}

/** No entry, no file, and no signal reached a fake. */
function nothingLeft(): void {
  expect(record()).toEqual([])
  expect(readdirSync(temp).filter((name) => name.startsWith('harness-engine-'))).toEqual([])
  expect(fake.signals()).toBeNull()
}

describe.skipIf(process.platform === 'win32')('an engine\'s command, on real processes', { timeout: 60_000 }, () => {
  beforeEach(() => {
    dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'engine-command-')))
    dataDir = folder('data')
    temp = folder('temp')
    for (const name of ['TMPDIR', 'TEMP', 'TMP']) vi.stubEnv(name, temp)
    vi.stubEnv('ADAPTER_DATA_DIR', dataDir)
    lines = []
    toEnd = []
    fake = engine('engine')
  })
  afterEach(async () => {
    // What starts a fake first.
    for (const end of toEnd.reverse()) await end()
    vi.unstubAllEnvs()
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })

  it.each(PLATFORMS.flatMap((platform): Array<[string, NodeJS.Platform, (starter: Harness) => void, number | string]> => [
    ['SIGKILL of its starter', platform, ({ pid }) => { process.kill(pid, 'SIGKILL') }, 'SIGKILL'],
    ['SIGINT of its starter\'s process group', platform, ({ pid }) => { process.kill(-pid, 'SIGINT') }, 'SIGINT'],
    ['SIGHUP of its starter\'s process group', platform, ({ pid }) => { process.kill(-pid, 'SIGHUP') }, 'SIGHUP'],
    ['its starter\'s exit', platform, (starter) => starter.closeInput(), 0],
  ]))('goes on past %s (as %s)', async (_, platform, end, as) => {
    const starter = harness(`${ENDS_WITH_ITS_INPUT}\n${call(platform, ['plugin', 'add', 'wait'], MINUTE)}`)
    const running = await started(starter)
    expect(running).toMatchObject({ engine: 'codex', words: 'plugin add', left: false })
    end(starter)
    await soon(() => starter.status() !== null)
    expect(starter.status()).toBe(as)
    expect(await next(platform, 0)).toEqual({ ...NONE, busy: true, running: { ...running, left: true } })
    await endsByItself(platform, running)
  })

  it.each(PLATFORMS)('goes on past its time, and its starter ends by itself (as %s)', async (platform) => {
    const starter = harness(`say(${call(platform, ['plugin', 'add', 'wait'], LIMIT_MS)})\nprocess.exitCode = 7`)
    const { running, ...answer } = await starter.said() as EngineAnswer
    expect(answer).toEqual({ ...NONE, timedOut: true })
    await soon(() => starter.status() !== null)
    expect(starter.status()).toBe(7)
    expect(await runs().running()).toEqual([running])
    await endsByItself(platform, running!)
  })

  it.each(PLATFORMS)('goes on past too much output (as %s)', async (platform) => {
    const starter = harness(`say(${call(platform, ['plugin', 'add', 'flood'], 20_000)})`)
    expect(await starter.said()).toEqual({ ...NONE, stdout: 'x'.repeat(BOUND) })
    expect(await fake.ended()).toBe('wrote it all')
    await soon(() => starter.status() !== null)
    nothingLeft()
    expect(await next(platform)).toMatchObject({ code: 3 })
    nothingLeft()
  })

  it.each(PLATFORMS)('hung, goes on past its daemon: a restarted one lists it, says its line, and starts none of its engine in any home (as %s)', async (platform) => {
    const other = engine('other')
    // What ends the daemon is the end of the process above it, as it would the one that supervises it.
    const daemon = args(`${ENDS_WITH_ITS_INPUT}\nsay(${call(platform, ['plugin', 'add', 'wait'], LIMIT_MS)})`)
    const above = harness(`
      const { spawn } = await import('node:child_process')
      spawn(process.execPath, ${JSON.stringify(daemon)}, { stdio: ['pipe', 'inherit', 'inherit'] }).once('exit', () => process.exit(1))
    `)
    const { running } = await above.said() as EngineAnswer
    const [{ by }] = record() as [{ by: number }]
    expect(by).not.toBe(above.pid)
    expect(alive(by)).toBe(true)
    process.kill(above.pid, 'SIGKILL')
    await soon(() => !alive(by))
    const pid = await fake.pid()

    const restarted = harness(`
      const run = (options, env) => engineRunner({ maxBytes: ${BOUND}, platform: ${JSON.stringify(platform)}, env: { ...process.env, ...env }, ...options })(['plugin', 'list'], 20000)
      const codex = { engine: 'codex', bin: ${JSON.stringify(fake.bin)} }
      const listed = await engineRuns(process.env.ADAPTER_DATA_DIR).running()
      const answers = [await run(codex), await run(codex, { CODEX_HOME: ${JSON.stringify(folder('home'))} })]
      const claude = await run({ engine: 'claude', bin: ${JSON.stringify(other.bin)} })
      say({ listed, answers, lines: answers.map((answer) => notOver('codex', answer)), claude })
    `)
    const busy = { ...NONE, busy: true, running }
    const line = { reason: 'busy', line: 'Codex has been working (plugin add) for 1 minute. Try again in a minute.' }
    expect(await restarted.said()).toEqual({
      listed: [running], answers: [busy, busy], lines: [line, line], claude: { code: 3, stdout: expect.any(String), stderr: 'warned\n' },
    })
    expect(readFileSync(join(at('engine'), 'started'), 'utf8')).toBe(`${pid}\n`)
    expect(other.signals()).toBeNull()
    await endsByItself(platform, running!)
  })
})

/**
 * `codex queue` on real Windows (../../cable/hosts/codexQueue.ts): found behind npm's shim, or in the ChatGPT app's package,
 * and started by the runner. Nothing of Harness's ends it, nor the runner, and both go on whatever becomes of the process
 * that sent. codexQueue.spec.ts has the rest, and codexQueue.real.spec.ts the same on macOS and Linux. The real Codex is
 * never run: a fake is a Node script in a throwaway folder, and it ends by itself. The clock is faked: 10 s are moved past.
 * Windows only; it runs on Windows CI.
 *   cd cli && npx vitest run src/lib/windows/codexQueue.windows.real.spec.ts
 */
import { spawn } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CodexQueueResult } from '../../cable/hosts/codexQueue.js'
import { MAX_TEXT } from '../../cable/hosts/text.js'
import { removeRoot } from '../../testing/removeRoot.js'
import { alive } from '../../testing/spawnedRuns.js'

// A person's own engine is named by neither, and no file of Harness's environment fills them as a module loads it.
vi.hoisted(() => { process.env.HARNESS_ENV_FILE = process.env.DOTENV_CONFIG_PATH = process.env.CLAUDE_PATH = process.env.CODEX_PATH = '' })

const CLI = fileURLToPath(new URL('../../..', import.meta.url))
const QUEUE = new URL('../../cable/hosts/codexQueue.ts', import.meta.url).href
const THREAD = '01a1de76-a3b7-7270-b39e-1245893274c1'
const q = JSON.stringify
/** Taken before the clock is faked: a real process is waited for in real time, where vi.waitFor would move the faked one. */
const realTimeout = setTimeout, realNow = performance.now.bind(performance)

/** It notes its arguments, the pid of its runner, which is its parent, and its own. Then it ends at once with the code EXITS,
 *  or without one with 0 once the file `go` is there. It ends by itself after 60 s. */
const FAKE = String.raw`
const { appendFileSync, existsSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const at = (name) => join(DIR, name)
process.on('exit', (code) => writeFileSync(at('exited-' + process.pid), 'code ' + code))
setTimeout(() => process.exit(1), 60000)
writeFileSync(at('args'), JSON.stringify(process.argv.slice(2)))
appendFileSync(at('runner'), process.ppid + '\n')
appendFileSync(at('pid'), process.pid + '\n')
if (EXITS !== null) process.exit(EXITS)
setInterval(() => { if (existsSync(at('go'))) process.exit(0) }, 20)
`

let dir = ''
let codexQueue: typeof import('../../cable/hosts/codexQueue.js')
/** The pids seen gone: a later process can be given one. */
let over = new Set<number>()
/** Ends the process that sent, where it is not this one, and gives its exit code or the signal that ended it. */
let endSender = async (): Promise<unknown> => null

const at = (...names: string[]): string => join(dir, ...names)
const noted = (name: string): string | null => {
  try {
    return readFileSync(at(name), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}
/** Whole lines alone: part of a number is another pid. Never this process: with no runner between, it is the parent. */
const pids = (name: 'runner' | 'pid'): number[] =>
  (noted(name) ?? '').split('\n').slice(0, -1).map(Number).filter((pid) => pid !== process.pid)
const soon = async <T>(check: () => T | Promise<T>): Promise<T> => {
  for (const until = realNow() + 20_000; ;) {
    try { return await check() } catch (error) { if (realNow() > until) throw error }
    await new Promise((resolve) => { realTimeout(resolve, 20) })
  }
}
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
/** Both go on; told to go, the fake ends by itself, and the runner with it. */
const goesByItself = async (both: [number, number]): Promise<void> => {
  expect(running()).toEqual(both)
  writeFileSync(at('go'), '')
  await soon(() => expect(noted(`exited-${both[1]}`)).toBe('code 0'))
  await soon(() => expect(running()).toEqual([]))
}

/** Makes [folders] and System32 this process's search path, however its name is spelled. */
function searchPath(...folders: string[]): void {
  const path = [...folders, join(process.env.SystemRoot ?? '', 'System32')].join(';')
  for (const name of Object.keys(process.env)) if (name.toLowerCase() === 'path') vi.stubEnv(name, path)
}

/** The fake, as [script]: it ends at once with the code it [exits] with, or with null once it is told to go. */
function writeFake(script: string, exits: number | null): void {
  mkdirSync(dirname(script), { recursive: true })
  const values: Record<string, unknown> = { DIR: dir, EXITS: exits }
  writeFileSync(script, FAKE.replace(/DIR|EXITS/g, (name) => q(values[name])))
}

/** npm's shim as `codex.cmd`, and the fake it runs, on the search path. */
function install(exits: number | null): void {
  copyFileSync(join(import.meta.dirname, 'fixtures', 'npm-codex.cmd'), at('codex.cmd'))
  writeFake(at('node_modules', '@openai', 'codex', 'bin', 'codex.js'), exits)
  // Node's folder is there for the shim, the fake's first: npm's shims, a real Codex's among them, can be in Node's.
  searchPath(dir, dirname(process.execPath))
}

/** Sends from one daemon's queue, whose ChatGPT app is in the folder [app] or not there. */
function sender(app: string | null = null): (text: string) => Promise<CodexQueueResult> {
  const { codexQueueDeps, createCodexQueue } = codexQueue
  const queue = createCodexQueue({ ...codexQueueDeps({ known: () => app, ask: async () => app }), cwd: dir })
  return (text) => queue.send(THREAD, text, app !== null, dir)
}

/** Sends from a process of its own, which then waits until `endSender`. Its clock is real. */
function sendElsewhere(): void {
  const script = `
    const { codexQueueDeps, createCodexQueue } = await import(${q(QUEUE)})
    setTimeout(() => {}, 60_000)
    const dir = ${q(dir)}
    await createCodexQueue({ ...codexQueueDeps({ known: () => null, ask: async () => null }), cwd: dir }).send(${q(THREAD)}, 'hi', false, dir)
  `
  const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], {
    cwd: CLI, stdio: ['ignore', 'ignore', 'inherit'], windowsHide: true,
  })
  const ended = new Promise((resolve) => { child.once('exit', (code, signal) => resolve(code ?? signal)) })
  endSender = () => {
    // TerminateProcess, as any signal is on Windows.
    child.kill()
    return ended
  }
}

describe.runIf(process.platform === 'win32')('codex queue on real Windows', { timeout: 60_000 }, () => {
  beforeEach(async () => {
    dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'codex-queue-')))
    over = new Set()
    endSender = async () => null
    // The home folder, and the folders in it that Windows names.
    for (const name of ['HOME', 'USERPROFILE']) vi.stubEnv(name, dir)
    vi.stubEnv('LOCALAPPDATA', at('AppData', 'Local'))
    vi.stubEnv('APPDATA', at('AppData', 'Roaming'))
    // Without Node's own folder until a fake is first on it: npm's shims can be there, a real Codex's among them.
    searchPath(dir)
    // Loaded once the home folder and the search path are the case's own.
    vi.resetModules()
    codexQueue = await import('../../cable/hosts/codexQueue.js')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'] })
    vi.spyOn(console, 'log').mockImplementation(() => {})
  }, 30_000)
  afterEach(async () => {
    vi.restoreAllMocks()
    vi.useRealTimers()
    vi.unstubAllEnvs()
    await endSender()
    const ended = new Set<number>()
    await soon(() => {
      const left = running()
      // Never one that noted its end, and none twice: its pid may be another process's by now. The runner ends with it, and
      // is waited for too.
      for (const pid of pids('pid').filter((pid) => left.includes(pid) && !ended.has(pid))) {
        if (noted(`exited-${pid}`) !== null) continue
        ended.add(pid)
        try { process.kill(pid, 'SIGKILL') } catch { /* gone */ }
      }
      expect(left).toEqual([])
    })
    await removeRoot(dir)
  }, 30_000)

  it('goes on past 10 s', async () => {
    install(null)
    const send = sender()
    const first = send('one')
    const both = await started()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await first).toEqual({ outcome: 'timeout' })
    expect(running()).toEqual(both)
    expect(await send('two')).toEqual({ outcome: 'busy' })
    await goesByItself(both)
    // Busy until its end is heard here, and one that starts then ends at once.
    await soon(async () => expect(await send('three')).toEqual({ outcome: 'queued' }))
  })

  it('the words reach the app\'s codex.exe whole', async () => {
    // Node itself, which reads its options before the script its arguments name, so the fake never gets to that one.
    const codex = at('package', 'app', 'resources', 'codex.exe')
    mkdirSync(dirname(codex), { recursive: true })
    copyFileSync(process.execPath, codex)
    writeFake(at('fake.cjs'), 0)
    vi.stubEnv('NODE_OPTIONS', `--require ${q(at('fake.cjs'))}`)
    const words = `say "hi" & echo %PATH% \\"\\\nline two `.padEnd(MAX_TEXT, 'x')
    expect(await sender(at('package'))(words)).toEqual({ outcome: 'queued' })
    expect(JSON.parse(noted('args')!)).toEqual(['--thread', THREAD, `--message=${words}`])
  })

  it.each<[number, CodexQueueResult]>([
    [0, { outcome: 'queued' }],
    [3, { outcome: 'failed', reason: 'exit 3', ran: 'path' }],
    // Its own 213 reads as the runner's, for an engine that gave no code.
    [213, { outcome: 'timeout' }],
  ])('its end: %i', async (exits, expected) => {
    install(exits)
    expect(await sender()('hi')).toEqual(expected)
    const [, fake] = await started()
    expect(noted(`exited-${fake}`)).toBe(`code ${exits}`)
  })

  it('a codex.exe that is no program is not known to have failed', async () => {
    writeFileSync(at('codex.exe'), 'not a program')
    // The runner's 213: it could not start it.
    expect(await sender()('hi')).toEqual({ outcome: 'timeout' })
    expect(noted('pid')).toBeNull()
  })

  it('goes on when the process that asked is ended', async () => {
    install(null)
    sendElsewhere()
    const both = await started()
    expect(await endSender()).toBe('SIGTERM')
    await goesByItself(both)
  })

  // Without Node's own folder in these two: a real Codex can be there.
  it.each<[string, () => void]>([
    ['no codex', () => {}],
    ['a batch file only cmd.exe runs', () => writeFileSync(at('codex.cmd'), '@echo off\r\nstart other %*\r\n')],
  ])('%s: no binary', async (_, install) => {
    install()
    expect(await sender()('hi')).toEqual({ outcome: 'failed', reason: 'no binary', ran: 'path' })
  })
})

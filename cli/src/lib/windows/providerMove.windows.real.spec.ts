/**
 * Codex's provider move on real Windows (../../engines/codex/providerMove.ts): asked as the engine worker asks it, with `codex`
 * found behind npm's shim and both of its commands started by the runner. Nothing of Harness's ends them, nor the runners, and
 * all go by themselves whatever becomes of the process that asked. providerMove.spec.ts has the rest, and
 * providerMove.real.spec.ts the same on macOS and Linux. The real Codex is never run: a fake is a Node script in a throwaway
 * folder, and it ends by itself. The clock is faked: 10 s are moved past. Windows only; it runs on Windows CI.
 *   cd cli && npx vitest run src/lib/windows/providerMove.windows.real.spec.ts
 */
import { spawn } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MoveProvider, ProviderMoved } from '../../engines/facets/providerMove.js'
import { removeRoot } from '../../testing/removeRoot.js'
import { alive } from '../../testing/spawnedRuns.js'

// A person's own engine is named by neither, and no file of Harness's environment fills them as a module loads it.
vi.hoisted(() => { process.env.HARNESS_ENV_FILE = process.env.DOTENV_CONFIG_PATH = process.env.CLAUDE_PATH = process.env.CODEX_PATH = '' })

const CLI = fileURLToPath(new URL('../../..', import.meta.url))
const MOVES = new URL('../../engines/providerMoves.ts', import.meta.url).href
const q = JSON.stringify
/** Taken before the clock is faked: a real process is waited for in real time, where vi.waitFor would move the faked one. */
const realTimeout = setTimeout, realNow = performance.now.bind(performance)

/** The two a move starts: `codex app-server` and `codex debug models`. Each notes under its own name. */
type Role = 'server' | 'catalog'
const ROLES: Role[] = ['server', 'catalog']
interface Behavior { answers: boolean; catalogEnds: boolean }

/** The server answers as Codex does, or nothing without ANSWERS, and ends once its input has and its `go` is there. The
 *  catalog's read prints its catalog and ends, or without CATALOG_ENDS does neither before its `go` is there. Before any of
 *  it come the pid of its runner, which is its parent, and its own. It ends by itself after 60 s. */
const FAKE = String.raw`
const { appendFileSync, existsSync, writeFileSync, writeSync } = require('node:fs')
const { join } = require('node:path')
const role = process.argv[2] === 'debug' ? 'catalog' : 'server'
const at = (name) => join(DIR, role + '-' + name)
process.on('exit', (code) => writeFileSync(at('exited'), 'code ' + code))
setTimeout(() => process.exit(1), 60000)
appendFileSync(at('runner'), process.ppid + '\n')
appendFileSync(at('pid'), process.pid + '\n')
const endsOnceTold = () => setInterval(() => { if (existsSync(at('go'))) process.exit(0) }, 20)
const say = (message) => writeSync(1, JSON.stringify(message) + '\n')
if (role === 'catalog') {
  if (CATALOG_ENDS) {
    say({ models: [{ slug: 'own-model', base_instructions: 'OWN' }] })
    process.exit(0)
  }
  endsOnceTold()
} else {
  const results = { initialize: {}, 'model/list': { data: [{ model: 'own-model', isDefault: true }] }, 'thread/fork': { thread: { id: 'new-thread' } } }
  require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
    const { id, method } = JSON.parse(line)
    if (id !== undefined && ANSWERS) say({ id, result: results[method] })
  })
  process.stdin.on('end', () => {
    writeFileSync(at('eof'), 'eof')
    endsOnceTold()
  })
}
`

let dir = ''
let moveConversation: MoveProvider
/** The pids seen gone: a later process can be given one. */
let over = new Set<number>()
/** Ends the process that asked, where it is not this one, and gives its exit code or the signal that ended it. */
let endAsker = async (): Promise<unknown> => null

const at = (...names: string[]): string => join(dir, ...names)
const noted = (role: Role, name: string): string | null => {
  try {
    return readFileSync(at(`${role}-${name}`), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}
/** Whole lines alone: part of a number is another pid. Never this process: with no runner between, it is the parent. */
const pids = (role: Role, name: 'runner' | 'pid'): number[] =>
  (noted(role, name) ?? '').split('\n').slice(0, -1).map(Number).filter((pid) => pid !== process.pid)
const soon = async <T>(check: () => T): Promise<T> => {
  for (const until = realNow() + 20_000; ;) {
    try { return check() } catch (error) { if (realNow() > until) throw error }
    await new Promise((resolve) => { realTimeout(resolve, 20) })
  }
}
const isNoted = (role: Role, name: string, text: string): Promise<void> => soon(() => expect(noted(role, name)).toBe(text))
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms)
/** The pids of the runner and of the fake, once both are noted. */
const started = (role: Role): Promise<[number, number]> => soon(() => {
  const both = [...pids(role, 'runner'), ...pids(role, 'pid')]
  expect(both).toHaveLength(2)
  return both as [number, number]
})
/** Those noted that still run, the runner first. */
const running = (role: Role): number[] => [...pids(role, 'runner'), ...pids(role, 'pid')].filter((pid) => {
  if (!alive(pid)) over.add(pid)
  return !over.has(pid)
})
const inputEnded = (): Promise<void> => isNoted('server', 'eof', 'eof')
/** Both go on; told to go, the fake ends by itself, and the runner with it. */
const goesByItself = async (role: Role, both: number[]): Promise<void> => {
  expect(running(role)).toEqual(both)
  writeFileSync(at(`${role}-go`), '')
  await isNoted(role, 'exited', 'code 0')
  await soon(() => expect(running(role)).toEqual([]))
}

/** Makes [folders] and System32 this process's search path, however its name is spelled. */
function searchPath(...folders: string[]): void {
  const path = [...folders, join(process.env.SystemRoot ?? '', 'System32')].join(';')
  for (const name of Object.keys(process.env)) if (name.toLowerCase() === 'path') vi.stubEnv(name, path)
}

/** npm's shim as `codex.cmd`, and the fake it runs, on the search path. */
function install({ answers = true, catalogEnds = true }: Partial<Behavior> = {}): void {
  copyFileSync(join(import.meta.dirname, 'fixtures', 'npm-codex.cmd'), at('codex.cmd'))
  const script = at('node_modules', '@openai', 'codex', 'bin', 'codex.js')
  mkdirSync(dirname(script), { recursive: true })
  const values: Record<string, unknown> = { DIR: dir, ANSWERS: answers, CATALOG_ENDS: catalogEnds }
  writeFileSync(script, FAKE.replace(/DIR|ANSWERS|CATALOG_ENDS/g, (name) => q(values[name])))
  // Node's folder is there for the shim, the fake's first: npm's shims, a real Codex's among them, can be in Node's.
  searchPath(dir, dirname(process.execPath))
}

/** A move to a grid, which reads no catalog, or home, and what it has come to so far. */
function move(toGrid: boolean): { moved?: ProviderMoved } {
  const come: { moved?: ProviderMoved } = {}
  void moveConversation({ sessionId: 'source', toGrid, args: [], command: 'codex', env: { ...process.env } as Record<string, string> })
    .then((moved) => { come.moved = moved })
  return come
}

/** Asks for a move from a process of its own, which then waits until `endAsker`. Its clock is real. */
function moveElsewhere(toGrid: boolean): void {
  const script = `
    const { providerMoveFor } = await import(${q(MOVES)})
    setTimeout(() => {}, 60_000)
    await providerMoveFor('codex')({ sessionId: 'source', toGrid: ${toGrid}, args: [], command: 'codex', env: { ...process.env } })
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

describe.runIf(process.platform === 'win32')('the provider move on real Windows', { timeout: 60_000 }, () => {
  beforeEach(async () => {
    dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'provider-move-')))
    over = new Set()
    endAsker = async () => null
    // The home folder, and the folders in it that Windows names.
    for (const name of ['HOME', 'USERPROFILE']) vi.stubEnv(name, dir)
    vi.stubEnv('LOCALAPPDATA', at('AppData', 'Local'))
    vi.stubEnv('APPDATA', at('AppData', 'Roaming'))
    // Without Node's own folder until a fake is first on it: npm's shims can be there, a real Codex's among them.
    searchPath(dir)
    // Which are left is the module's own state, so each case has a module of its own.
    vi.resetModules()
    moveConversation = (await import('../../engines/providerMoves.js')).providerMoveFor('codex')!
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    vi.spyOn(console, 'log').mockImplementation(() => {})
  }, 30_000)
  afterEach(async () => {
    vi.restoreAllMocks()
    vi.useRealTimers()
    vi.unstubAllEnvs()
    await endAsker()
    const ended = new Set<number>()
    await soon(() => {
      const left = ROLES.flatMap(running)
      // Never one that noted its end, and none twice: its pid may be another process's by now. The runner ends with it, and
      // is waited for too.
      for (const role of ROLES) {
        for (const pid of pids(role, 'pid').filter((pid) => left.includes(pid) && !ended.has(pid))) {
          if (noted(role, 'exited') !== null) continue
          ended.add(pid)
          try { process.kill(pid, 'SIGKILL') } catch { /* gone */ }
        }
      }
      expect(left).toEqual([])
    })
    await removeRoot(dir)
  }, 30_000)

  it('answers once both have ended, the fake and its runner', async () => {
    install()
    const come = move(false)
    const both = await started('server')
    await inputEnded()
    expect(come).toEqual({})
    expect(noted('catalog', 'exited')).toBe('code 0')
    expect(running('catalog')).toEqual([])
    expect(running('server')).toEqual(both)
    writeFileSync(at('server-go'), '')
    await soon(() => expect(come).toEqual({ moved: { threadId: 'new-thread' } }))
    expect(running('server')).toEqual([])
    expect(noted('server', 'exited')).toBe('code 0')
  })

  it('nothing is ended at 10 s', async () => {
    install()
    const come = move(true)
    const both = await started('server')
    await inputEnded()
    await advance(10_000)
    await soon(() => expect(come).toEqual({ moved: { refused: 'Codex did not end after the fork' } }))
    await goesByItself('server', both)
  })

  describe('goes by itself when the process that asked is ended', () => {
    it('the server', async () => {
      install({ answers: false })
      moveElsewhere(true)
      const both = await started('server')
      expect(noted('server', 'eof')).toBeNull()
      expect(await endAsker()).toBe('SIGTERM')
      await inputEnded()
      await goesByItself('server', both)
    })

    it('the catalog\'s read', async () => {
      install({ catalogEnds: false })
      moveElsewhere(false)
      const server = await started('server')
      const catalog = await started('catalog')
      expect(await endAsker()).toBe('SIGTERM')
      await inputEnded()
      await goesByItself('catalog', catalog)
      await goesByItself('server', server)
    })
  })

  it('no codex: it is refused, and nothing is started', async () => {
    const come = move(true)
    await soon(() => expect(come).toEqual({ moved: { refused: 'spawn codex ENOENT' } }))
    for (const role of ROLES) expect(noted(role, 'pid')).toBeNull()
  })
})

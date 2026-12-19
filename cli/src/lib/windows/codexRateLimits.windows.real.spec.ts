/**
 * A Codex rate-limit read on real Windows (../codexRateLimits.ts): through the runner, over real pipes, with the bare name
 * found on the search path. codexRateLimits.spec.ts has the rest, and the same read on macOS and Linux. The Codex is a fake,
 * a Node script behind npm's own shim in a throwaway folder: the real one is never run. Windows only; it runs on Windows CI.
 *   cd cli && npx vitest run src/lib/windows/codexRateLimits.windows.real.spec.ts
 */
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeRoot } from '../../testing/removeRoot.js'
import { alive } from '../../testing/spawnedRuns.js'
import { readCodexRateLimits, type CodexRateLimits } from '../codexRateLimits.js'
import { startEngine, type EngineProcess } from '../engineProcess.js'

// No file of Harness's environment is read: one can name a person's own Codex, as a module loads it, and a path
// outranks the search path.
vi.hoisted(() => { process.env.HARNESS_ENV_FILE = process.env.DOTENV_CONFIG_PATH = '' })

const PRIMARY = { usedPercent: 42, windowDurationMins: 300, resetsAt: 1_762_500_000 }
const ANSWER: CodexRateLimits = { ok: true, at: expect.any(Number) as number, account: 'a@example.invalid:acct-codex', primary: PRIMARY, secondary: null }

/** A `codex app-server` that answers both requests and ends at the end of its input; with WAITS, only once the file `go` is
 *  there. Its pid comes first, so a read that was answered has noted it. */
const FAKE = String.raw`
const { appendFileSync, existsSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const at = (name) => join(DIR, name)
process.on('exit', () => appendFileSync(at('exited'), process.pid + '\n'))
setTimeout(() => process.exit(1), 60000)
appendFileSync(at('pid'), process.pid + '\n')
const say = (message) => process.stdout.write(JSON.stringify(message) + '\n')
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method } = JSON.parse(line)
  if (method === 'initialize') say({ id, result: {} })
  if (method === 'account/read') say({ id, result: { account: { type: 'chatgpt', email: 'a@example.invalid' } } })
  if (method === 'account/rateLimits/read') say({ id, result: { accountId: 'acct-codex', rateLimits: { primary: PRIMARY, secondary: null } } })
})
process.stdin.on('end', () => {
  writeFileSync(at('eof'), 'eof')
  if (!WAITS) process.exit(0)
  setInterval(() => {
    if (!existsSync(at('go'))) return
    writeFileSync(at('done'), 'done')
    process.exit(0)
  }, 20)
})
`

let dir = ''
let starts: EngineProcess[] = []
const at = (...names: string[]): string => join(dir, ...names)
const noted = (name: string): string | null => {
  try {
    return readFileSync(at(name), 'utf8')
  } catch {
    return null
  }
}
const pids = (name: 'pid' | 'exited'): number[] => (noted(name) ?? '').split('\n').filter(Boolean).map(Number)
const soon = <T>(check: () => T): Promise<T> => vi.waitFor(check, { timeout: 20_000, interval: 20 })
const gone = (list: number[]): Promise<void> => soon(() => expect(list.filter(alive)).toEqual([]))

/** npm's shim as `codex.cmd`, and the fake it runs. */
function installCodex({ waits }: { waits: boolean }): void {
  copyFileSync(join(import.meta.dirname, 'fixtures', 'npm-codex.cmd'), at('codex.cmd'))
  const script = at('node_modules', '@openai', 'codex', 'bin', 'codex.js')
  mkdirSync(dirname(script), { recursive: true })
  const values: Record<string, unknown> = { DIR: dir, PRIMARY, WAITS: waits }
  writeFileSync(script, FAKE.replace(/DIR|PRIMARY|WAITS/g, (name) => JSON.stringify(values[name])))
}

/** Makes [folders] and System32 this process's search path, however its name is spelled. */
function searchPath(...folders: string[]): void {
  const path = [...folders, join(process.env.SystemRoot ?? '', 'System32')].join(';')
  for (const name of Object.keys(process.env)) if (name.toLowerCase() === 'path') vi.stubEnv(name, path)
}

/** What a read in this case's own home comes to, however slow the machine is. */
async function read(): Promise<CodexRateLimits> {
  const result = await readCodexRateLimits({
    codexHome: dir,
    start: (options) => {
      const engine = startEngine(options)
      starts.push(engine)
      return engine
    },
  })
  return !result.ok && result.reason === 'late' ? result.settled : result
}

/** The pids of the runner and of the fake: of one start, however many reads there were. */
function both(): number[] {
  const all = [...starts.map(({ pid }) => pid!), ...pids('pid')]
  expect(new Set(all).size).toBe(2)
  return all
}

describe.runIf(process.platform === 'win32')('a Codex rate-limit read on real Windows', { timeout: 60_000 }, () => {
  beforeEach(() => {
    dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'codex-rate-limits-')))
    starts = []
  })
  afterEach(async () => {
    vi.unstubAllEnvs()
    // Never one that noted its end: its pid may be another process's by now. The runner ends with it.
    const left = pids('pid').filter((pid) => !pids('exited').includes(pid))
    for (const pid of left) try { process.kill(pid, 'SIGKILL') } catch { /* gone */ }
    await gone(left)
    await removeRoot(dir)
  }, 30_000)

  it('answers through the runner, and goes once its input is closed', async () => {
    installCodex({ waits: false })
    searchPath(dir, dirname(process.execPath))
    expect(await read()).toEqual(ANSWER)
    const started = both()
    expect(await starts[0]!.ended).toBe(0)
    expect(noted('eof')).toBe('eof')
    await gone(started)
    expect(await read()).toEqual(ANSWER)
    expect(both()).toEqual(started)
  })

  it('one that ignores the end of its input is not ended', async () => {
    installCodex({ waits: true })
    searchPath(dir, dirname(process.execPath))
    expect(await read()).toEqual(ANSWER)
    const started = both()
    await soon(() => expect(noted('eof')).toBe('eof'))
    expect(started.filter(alive)).toEqual(started)
    writeFileSync(at('go'), '')
    await soon(() => expect(noted('done')).toBe('done'))
    expect(await starts[0]!.ended).toBe(0)
    await gone(started)
  })

  // Without Node's own folder in the last two: npm's shims can be there, a real Codex's among them.
  it('no codex is missing', async () => {
    searchPath(dir)
    expect(await read()).toEqual({ ok: false, reason: 'missing' })
    expect(starts).toEqual([])
  })

  it('a codex.cmd that is no shim is failed', async () => {
    writeFileSync(at('codex.cmd'), '@echo off\r\nstart other %*\r\n')
    searchPath(dir)
    expect(await read()).toEqual({ ok: false, reason: 'failed' })
    expect(starts).toEqual([])
  })
})

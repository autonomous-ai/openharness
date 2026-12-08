/** Each way to stop a pass, and what a signal to Codex does (checks/stops.ts), on stand-ins: a runner and a Codex of this
 *  spec's own, which do as the real ones do but for what a test has them do. No process here is named for Codex, each login is a
 *  dummy one, and each process is gone when its test is over. */
import { ChildProcess, spawn } from 'node:child_process'
import { subscribe, unsubscribe } from 'node:diagnostics_channel'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import { pathToFileURL } from 'node:url'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import { firstLoss, inFolder, killed, loss, run, stop, STOPS, watchEnd, type StopName } from './checks/stops.js'
import { pinCodex, Refused } from './lib/codex.js'
import { STUB_STOCK } from './lib/codexProbe.js'
import { alive, makeHelper, makeProgram, psOf } from './testing/codexFake.js'

const made = vi.hoisted(() => {
  // lib/agents.ts looks for claude as it loads: it finds none.
  const { PATH } = process.env
  process.env.PATH = '/usr/bin:/bin'
  return {
    PATH,
    account: '',
    /** What ps is taken to say of a pid. */
    ps: (said: { ppid: number; start: string } | null, _pid: number) => said,
  }
})

// The account is a stand-in folder, so a guard that fails reaches nothing of the person's.
vi.mock('node:os', async (original) => {
  const os = await original<typeof import('node:os')>()
  const userInfo = () => ({ ...os.userInfo(), homedir: made.account })
  return { ...os, userInfo, default: { ...os, userInfo } }
})

vi.mock('./testing/codexFake.js', async (original) => {
  const fake = await original<typeof import('./testing/codexFake.js')>()
  return { ...fake, psOf: (pid: number) => made.ps(fake.psOf(pid), pid) }
})

process.env.PATH = made.PATH
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

/** What the stand-in for Codex does that Codex does not. */
interface Codex {
  /** It never saves what its nth refresh gave, and goes no further: the moment before it would. */
  unsaved?: number
  /** It goes no further once it has saved what its nth refresh gave. */
  saved?: number
  /** It goes on with what its nth refresh gave, and does not save it. */
  forgets?: number
  /** It ends where it would refresh what it was given. */
  quits?: true
  /** Its nth refresh is saved half. */
  torn?: number
  /** Its nth refresh is saved in place of the link. */
  replaces?: number
  /** It ends with this. */
  exit?: number
  /** What it says a command ended with. */
  told?: number
  /** What a command says its pid is; '-' where it says none. */
  pid?: string
  /** It asks for a refresh with what its first gave, after its second. */
  reuses?: true
  /** Its case asks for nothing. */
  silent?: true
  /** Its case asks once its runner has ended. */
  orphaned?: true
  /** It goes on once its case has had its answer. */
  stays?: true
  /** It first asks with this token, and its login's file has it at its end. */
  brings?: string
  writes?: true
  /** It is refreshed first with what another login has. */
  elsewhere?: true
  /** It first asks with what its login has, which is past its time. */
  early?: true
}

/** What the stand-in for the runner does that the runner does not. */
interface Runner {
  /** It ends with this before its case. */
  first?: number
  /** It ends with this once its case's Codex is in the mark. */
  leaves?: number
  /** What it ends with at a stop. */
  exit?: number
  /** It hears no signal. */
  deaf?: true
  /** It signals its Codex. */
  kills?: NodeJS.Signals
  /** It takes the link, or has it lead elsewhere. */
  unlinks?: true
  relinks?: true
  /** It leaves a file of this name beside the login. */
  temp?: string
  /** It makes what says that a home is another's too, or changes a file of it. */
  plants?: true
  alters?: true
  /** It writes no row, or one with another word. */
  silent?: true
  reason?: string
  failure?: string
  twice?: true
  /** It writes one before its stop too. */
  early?: true
  /** It kills itself at its stop, once it has done the rest. */
  dies?: true
  /** What it says is its run. */
  record?: { pid?: number; start?: string } | null
  /** The pid it says to end. */
  prints?: string
}

const STAND_IN = String.raw`
const fs = require('node:fs')
const path = require('node:path')
const { spawn } = require('node:child_process')
const [, file] = process.argv
const { CODEX_HOME: home, CODEX_REFRESH_TOKEN_URL_OVERRIDE: oauth, TMPDIR: tmp } = process.env
const at = (name) => path.join(path.dirname(file), '..', name)
fs.appendFileSync(at('pids'), process.pid + '\n')
const how = JSON.parse(fs.readFileSync(at('codex.json'), 'utf8'))[tmp.includes('/runs/') ? 'pass' : 'direct']
const link = path.join(home, 'auth.json')
const base = /^base_url = "([^"]+)"/m.exec(fs.readFileSync(path.join(home, 'config.toml'), 'utf8'))[1]
const tokensIn = () => JSON.parse(fs.readFileSync(link, 'utf8')).tokens
let tokens = tokensIn()
let refreshes = 0
const post = (url, body) => fetch(url, {
  method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + tokens.access_token }, body: JSON.stringify(body),
})
fs.appendFileSync(at('bases'), base + '\n')
// Codex's own skills come as it begins, and may come later too.
const skill = (name) => {
  fs.mkdirSync(path.join(home, 'skills', '.system'), { recursive: true })
  fs.writeFileSync(path.join(home, 'skills', '.system', name), name)
}
// None outlives its test, whatever a test does.
const forever = () => new Promise(() => setTimeout(() => process.exit(9), 60_000))

async function refresh() {
  const answer = await post(oauth, { refresh_token: how.elsewhere && refreshes === 0 ? 'stub-refresh-0-of-another' : tokens.refresh_token })
  if (!answer.ok) process.exit(1)
  tokens = { ...tokens, ...await answer.json() }
  const n = ++refreshes + (process.argv[2] === 'exec' && tmp.includes('/runs/') ? 1 : 0)
  if (how.unsaved === n) await forever()
  const text = JSON.stringify({ auth_mode: 'chatgpt', tokens })
  if (how.torn === n) fs.writeFileSync(fs.realpathSync(link), text.slice(0, -20))
  else if (how.replaces === n) {
    fs.unlinkSync(link)
    fs.writeFileSync(link, text)
  } else if (how.forgets !== n) {
    const temp = path.join(path.dirname(fs.realpathSync(link)), '.auth-' + process.pid)
    fs.writeFileSync(temp, text, { mode: 0o600 })
    fs.renameSync(temp, fs.realpathSync(link))
  }
  if (how.reuses && n === 2) await post(oauth, { refresh_token: 'stub-refresh-1' })
  fs.appendFileSync(at('refreshed'), n + '\n')
  if (how.saved === n) await forever()
}

const ran = (cmd) => new Promise((done) => {
  if (how.pid === '-') {
    fs.writeFileSync(at('muted'), '')
    return void forever()
  }
  if (how.pid !== undefined) {
    fs.writeFileSync(path.join(tmp, '.pid'), how.pid)
    fs.renameSync(path.join(tmp, '.pid'), path.join(tmp, 'pid'))
    return void forever()
  }
  const child = spawn('/bin/zsh', ['-c', cmd], { stdio: 'ignore' })
  fs.appendFileSync(at('pids'), child.pid + '\n')
  child.on('exit', (code, signal) => done(how.told ?? code ?? (signal === 'SIGTERM' ? 143 : 137)))
})

async function answered(item) {
  if (item.type === 'function_call' && item.name === 'exec_command') {
    return 'Chunk ID: 000000\nWall time: 1.0 seconds\nProcess exited with code ' + await ran(JSON.parse(item.arguments).cmd) + '\nOutput:\n'
  }
  if (item.type === 'function_call') return 'unsupported call'
  const texts = []
  const Script = Object.getPrototypeOf(async () => {}).constructor
  await new Script('text', 'tools', item.input)((text) => texts.push(text), { exec_command: async ({ cmd }) => ({ exit_code: await ran(cmd), output: '' }) })
  return texts.map((text) => ({ type: 'input_text', text }))
}

async function turn() {
  skill('first')
  if (how.silent && process.argv[2] === 'exec') await forever()
  while (how.orphaned && process.argv[2] === 'exec' && process.ppid !== 1) await new Promise((done) => setImmediate(done))
  if (how.early) await post(base + '/responses', {})
  if (JSON.parse(Buffer.from(tokens.access_token.split('.')[1], 'base64url')).exp < Date.now() / 1000) await refresh()
  const input = [{ type: 'message', role: 'user', content: [] }]
  if (how.brings) await fetch(base + '/responses', { method: 'POST', body: '{}', headers: { authorization: 'Bearer ' + how.brings } })
  for (;;) {
    const answer = await post(base + '/responses', { input })
    if (answer.ok) skill('request-' + input.length)
    if (answer.status === 401) {
      const now = how.torn ? tokens : tokensIn()
      if (now.access_token !== tokens.access_token) tokens = now
      else if (how.quits) process.exit(1)
      else await refresh()
      continue
    }
    const { item } = JSON.parse(/^data: (.*"response\.output_item\.done".*)$/m.exec(await answer.text())[1])
    input.push(item)
    if (item.type === 'message') {
      if (how.writes) fs.writeFileSync(fs.realpathSync(link), JSON.stringify({ tokens: { ...tokens, access_token: how.brings } }))
      return
    }
    input.push({ type: item.type + '_output', call_id: item.call_id, output: await answered(item) })
  }
}
if (process.argv[2] === '--version') console.log('codex-cli 0.172.0')
// One that loses its server waits for it without end (unbounded_connection_retries in codex-rs/features/src/lib.rs at rust-v0.172.0).
else turn().then(() => process.argv[2] !== 'exec' ? process.exit(0) : how.stays ? forever() : process.exit(how.exit ?? 0), forever)
`

const RUNNER = String.raw`
import { spawn, spawnSync } from 'node:child_process'
import { appendFileSync, mkdirSync, readFileSync, readdirSync, readlinkSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
const here = (name) => join(dirname(process.argv[1]), name)
const how = JSON.parse(readFileSync(here('runner.json'), 'utf8'))
const { link, linkSessions, openHome, setRunning, takeHome } = await import(how.lib + 'codexHome.ts')
const { leftLines } = await import(how.lib + 'codexExec.ts')
const { commandPids } = await import(how.lib + 'codexOthers.ts')
const { listed, psOf } = await import(how.testing + 'codexFake.ts')
const arg = (name) => process.argv[process.argv.indexOf(name) + 1]
const preload = JSON.parse(readFileSync(process.env.CODEX_PRELOAD, 'utf8'))
const bin = process.env.PATH.split(':')[0]
const claude = (...args) => spawnSync('claude', args, { encoding: 'utf8', env: process.env })
appendFileSync(how.pids, process.pid + '\n')
writeFileSync(here('started.json'), JSON.stringify({
  args: process.argv.slice(2), env: process.env, cwd: process.cwd(), preload, bin: readdirSync(bin).sort(), linked: readlinkSync(join(bin, 'codex')),
  version: claude('--version').stdout, judge: claude('-p', 'x').status, state: readFileSync(join(arg('--flow'), '_state.json'), 'utf8'), terminal: process.stderr.isTTY === true,
  sessions: readlinkSync(join(arg('--codex-home'), 'sessions')), logs: readdirSync(preload.log).sort(),
}))
if (how.first !== undefined) {
  if (how.plants) mkdirSync(join(arg('--codex-home'), 'plugins'))
  console.error('the first words\nthe last words')
  process.exit(how.first)
}
const home = openHome(arg('--codex-home'), arg('--codex-auth'), how.account)
takeHome(home, null)
link(home)
linkSessions(home)
writeFileSync(join(home.dir, 'config.toml'), 'base_url = "' + preload.stub.base + '/v1"\n')
const root = join(process.env.TMPDIR, 'work', 'one')
mkdirSync(join(root, 'tmp'), { recursive: true })
const env = { PATH: '/usr/bin:/bin', HOME: root, CODEX_HOME: home.dir, TMPDIR: join(root, 'tmp'), CODEX_REFRESH_TOKEN_URL_OVERRIDE: preload.stub.base + '/oauth/token' }
if (spawnSync(preload.file, ['probe'], { env }).status !== 0) process.exit(2)
const child = spawn(preload.file, ['exec'], { env, detached: true, stdio: 'ignore' })
if (how.record !== null) setRunning(home, { pid: child.pid, start: psOf(child.pid).start, root, ...how.record })
if (how.leaves !== undefined) process.exit(how.leaves)
const row = (reason) => {
  const line = JSON.stringify({ failure_class: how.failure ?? 'timeout', reason: how.reason ?? reason }) + '\n'
  mkdirSync(join(arg('--flow'), 'baseline'), { recursive: true })
  appendFileSync(join(arg('--flow'), 'baseline', 'errors.jsonl'), how.twice ? line + line : line)
}
if (how.early) row('early')
const stopped = (reason) => {
  if (how.kills) process.kill(child.pid, how.kills)
  if (how.unlinks || how.relinks) unlinkSync(join(home.dir, 'auth.json'))
  if (how.relinks) symlinkSync('/dev/null', join(home.dir, 'auth.json'))
  if (how.temp) writeFileSync(join(dirname(home.auth), how.temp), '')
  if (how.plants) mkdirSync(join(home.dir, 'plugins'))
  if (how.alters) appendFileSync(join(home.dir, 'config.toml'), '# more\n')
  if (!how.silent) row(reason)
  const commands = how.prints !== undefined ? how.prints.split(' ').filter(Boolean) : commandPids(listed(preload.log, () => [child.pid]), child.pid)
  for (const line of leftLines({ pid: child.pid, ranS: 1, commands, root })) console.error(line)
  if (how.dies) process.kill(process.pid, 'SIGKILL')
  process.exit(how.exit ?? 6)
}
if (how.deaf && how.plants) mkdirSync(join(home.dir, 'plugins'))
const heard = (reason) => how.deaf ? writeFileSync(here('heard'), reason) : stopped(reason)
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => heard(signal))
process.on('SIGUSR2', () => heard('time'))
child.on('exit', () => process.exit(0))
`

const PASS_MS = 45_000
const RUN_MS = 30_000
const END_MS = 10_000
const LATER = 'Mon Nov 30 23:59:59 2099'

let dir: string
let base: string
let on: { base: string; runner: string }
let kill: MockInstance<typeof process.kill>
const neighbours: ChildProcess[] = []

const at = (...names: string[]): string => join(dir, ...names)
const how = (o: { pass?: Codex; direct?: Codex; runner?: Runner } = {}): void => {
  writeFileSync(at('cask', 'codex.json'), JSON.stringify({ pass: o.pass ?? {}, direct: o.direct ?? {} }))
  const url = (name: string): string => `${pathToFileURL(join(import.meta.dirname, name)).href}/`
  writeFileSync(at('runner', 'runner.json'), JSON.stringify({ lib: url('lib'), testing: url('testing'), account: made.account, pids: at('cask', 'pids'), ...o.runner }))
}
/** Every process of the stand-ins, and of their commands. */
const pids = (): number[] => existsSync(at('cask', 'pids')) ? readFileSync(at('cask', 'pids'), 'utf8').split('\n').filter(Boolean).map(Number) : []
const started = () => JSON.parse(readFileSync(at('runner', 'started.json'), 'utf8')) as {
  args: string[]; env: Record<string, string>; cwd: string; preload: object; bin: string[]; linked: string; version: string; judge: number; state: string
  terminal: boolean; sessions: string; logs: string[]
}
const why = (what: Promise<unknown>): Promise<unknown> => what.then(() => 'it did not fail', (error: unknown) => error)
/** The pids that were signalled by their number: a child's own handle signals no other process. */
const signalled = (): number[] => kill.mock.calls.map(([pid]) => pid)
/** Goes on once it is so. What is asked for is told by another process, in a file. */
async function until(is: () => boolean): Promise<void> {
  while (!is()) await new Promise((done) => setImmediate(done))
}
/** Acts once the stand-in has done with what its second refresh gave: which of the two comes first is no part of the test. */
async function later<T>(act: (ms: number) => Promise<T>): Promise<T> {
  const file = at('cask', 'refreshed')
  rmSync(file, { force: true })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const ended = act(1)
  await until(() => existsSync(file) && readFileSync(file, 'utf8').endsWith('2\n'))
  vi.advanceTimersByTime(1)
  const did = await ended
  vi.useRealTimers()
  return did
}
async function isThere(pid: number): Promise<boolean> {
  const watch = watchEnd(pid)
  const there = await watch.up
  watch.stop()
  return there
}
/** Ends a stand-in that a test was left with. */
async function ends(pid: number): Promise<void> {
  const watch = watchEnd(pid)
  if (!await watch.up) return
  signal.call(process, pid, 'SIGKILL')
  await watch.ended
}
/** Waits until each stand-in has ended by itself. */
async function overAll(): Promise<void> {
  for (const pid of pids()) if (alive(pid)) await watchEnd(pid).ended
}

beforeAll(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'stops-')))
  base = at('base')
  on = { base, runner: at('runner', 'runner.mjs') }
  made.account = at('account')
  for (const name of ['account', 'base', 'cask', 'cask/bin', 'path', 'runner']) mkdirSync(at(name))
  makeProgram(at('cask', 'bin', 'stand-in'), STAND_IN)
  makeHelper(at('cask', 'bin'))
  symlinkSync(at('cask', 'bin', 'stand-in'), at('path', 'codex'))
  writeFileSync(on.runner, RUNNER)
  vi.stubEnv('PATH', `${at('path')}:/usr/bin:/bin`)
  pinCodex()
})

afterAll(() => {
  vi.unstubAllEnvs()
  rmSync(dir, { recursive: true, force: true })
})

const { kill: signal } = process

beforeEach(() => {
  for (const file of [...['pids', 'bases', 'muted', 'refreshed'].map((name) => at('cask', name)), at('runner', 'started.json'), at('runner', 'heard')]) rmSync(file, { force: true })
  how()
  // A guard that fails reaches no group, not every process, and nothing the stand-ins did not start.
  kill = vi.spyOn(process, 'kill').mockImplementation((pid, name) => {
    if (!pids().includes(pid)) throw new Error(`${pid} is none of the test's`)
    return signal.call(process, pid, name)
  })
})

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  made.ps = (said) => said
  for (const child of neighbours.splice(0)) {
    const ended = new Promise((done) => child.once('exit', done))
    child.stdin!.end()
    if (child.exitCode === null && child.signalCode === null) await ended
  }
  const left: number[] = []
  // One that is about to be gone is on the list still, and the kernel knows it no more.
  for (const pid of pids()) if (alive(pid) && await isThere(pid)) left.push(pid)
  for (const pid of left) signal.call(process, pid, 'SIGKILL')
  // A test that failed leaves nothing for the next.
  for (const name of readdirSync(base)) rmSync(join(base, name), { recursive: true, force: true })
  expect(left, 'what a test started is gone with it').toEqual([])
  const bases = new Set(existsSync(at('cask', 'bases')) ? readFileSync(at('cask', 'bases'), 'utf8').split('\n').filter(Boolean) : [])
  for (const base of bases) await expect(fetch(base), 'a stub is gone with its check').rejects.toThrow()
})

/** A process of the test's own, which ends with its input. */
function neighbour(): ChildProcess & { pid: number } {
  const child = spawn('/bin/cat', [], { stdio: ['pipe', 'ignore', 'ignore'] })
  child.stdin!.on('error', () => {})
  neighbours.push(child)
  return child as ChildProcess & { pid: number }
}

/** Nothing of it is left. After a foreign fault all of it stays: that is looked at, and taken. */
function leaves(foreign = false): void {
  const names = readdirSync(base)
  expect(names).toEqual(foreign ? [expect.stringMatching(/^work-\w{6}$/)] : [])
  for (const name of names) {
    expect(readdirSync(join(base, name))).toEqual(expect.arrayContaining([expect.stringMatching(/^codex-home-/)]))
    rmSync(join(base, name), { recursive: true })
  }
}

describe("how a process ends that is no child of the check's", () => {
  /** A process whose parent has ended, so nobody else is told how it ends. It goes on until its input ends. */
  async function orphan(ends: string): Promise<{ pid: number; go(): void }> {
    const child = spawn('/bin/sh', ['-c', `/bin/sh -c 'echo $$ >&4; read x <&3; ${ends}' & exit 0`], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] })
    const [, , , input, output] = child.stdio as unknown as [null, null, null, Writable, Readable]
    input.on('error', () => {})
    const [[said]] = await Promise.all([once(output, 'data'), once(child, 'exit')])
    return { pid: Number(String(said)), go: () => { input.end('x\n') } }
  }

  it.each([['exit 0', '0'], ['exit 3', '3'], ['kill -TERM $$', 'SIGTERM'], ['kill -KILL $$', 'SIGKILL']])('is told: %s', async (ends, told) => {
    const { pid, go } = await orphan(ends)
    const watch = watchEnd(pid)
    expect(await watch.up).toBe(true)
    expect(psOf(pid)!.ppid).not.toBe(process.pid)
    go()
    expect(await watch.ended).toBe(told)
  })

  it('is not seen where it had ended before', async () => {
    const { pid, go } = await orphan('exit 4')
    const first = watchEnd(pid)
    await first.up
    go()
    await first.ended
    const watch = watchEnd(pid)
    expect([await watch.up, await watch.ended]).toEqual([false, 'not seen'])
  })

  it('is not taken for one that had ended where it may not be asked of', async () => {
    // The system's own, whose end is told to the system alone. It is asked of, and gets no signal.
    expect(await why(watchEnd(1).up)).toMatchObject({ message: 'the end of a process cannot be asked' })
    expect(signalled()).toEqual([])
  })

  it('is not waited for any longer once nobody asks', async () => {
    const child = neighbour()
    const watch = watchEnd(child.pid)
    expect(await watch.up).toBe(true)
    watch.stop()
    expect(await watch.ended).toBe('not seen')
    expect(alive(child.pid)).toBe(true)
    expect(signalled()).toEqual([])
  })
})

describe('a folder of its own', () => {
  it.each<[string, Error, number]>([
    ['a foreign fault', new Refused(6, 'x'), 1], ['another refusal', new Refused(2, 'x'), 0], ['an error nobody named', Object.assign(new Error('x'), { exit: 6 }), 0],
  ])('after %s', async (_, error, left) => {
    expect(await why(inFolder(base, async (dir) => {
      writeFileSync(join(dir, 'file'), '')
      throw error
    }))).toBe(error)
    expect(readdirSync(base)).toHaveLength(left)
    for (const name of readdirSync(base)) rmSync(join(base, name), { recursive: true })
  })

  it('is new, and goes with what it was for', async () => {
    const dirs = [await inFolder(base, async (dir) => dir), await inFolder(base, async (dir) => dir)]
    expect(new Set(dirs).size).toBe(2)
    for (const dir of dirs) expect(dir).toMatch(new RegExp(`^${base}/work-\\w{6}$`))
    leaves()
  })
})

describe('a stop', () => {
  it('is one of six', () => {
    expect(STOPS).toEqual(["the case's time", 'Ctrl-C', 'SIGTERM', 'the runner killed outright', 'its terminal closed', 'the safe stop'])
  })

  it.each(STOPS)('%s: where its Codex is left alone, goes on, saves and ends by itself, there is no fault', async (name) => {
    const acts = vi.spyOn(ChildProcess.prototype, 'kill')
    expect(await stop(name, 3, on)).toEqual({ name, faults: [] })
    // A pass is three stand-in starts; each of the safe stop's two passes runs a command too.
    expect(pids()).toHaveLength(name === 'the safe stop' ? 2 * 3 + 2 : 3)
    leaves()
    // A pass is stopped once, and is told to end once it has ended. What is typed is no signal.
    expect(acts.mock.calls.filter(([signal]) => signal !== undefined)).toHaveLength({ 'Ctrl-C': 1, 'the safe stop': 4 }[name as string] ?? 2)
    // Two of them are asked of a runner in a terminal of its own.
    expect(started().terminal).toBe(['Ctrl-C', 'its terminal closed'].includes(name))
    // A command of the run's own, ended by the pid that was printed, and nothing else by a number.
    expect(signalled()).toHaveLength(name === 'the safe stop' ? 2 : 0)
  })

  it('starts the runner with a fake claude alone on its PATH, a HOME of its own and no profile of the account', async () => {
    await stop('SIGTERM', 0, on)
    const { args, env, cwd, preload, bin, linked, version, judge, state, sessions, logs } = started()
    const folder = dirname(env.HOME!)
    expect(dirname(folder)).toBe(base)
    const own = (name: string): string => join(folder, name)
    const home = args[args.indexOf('--codex-home') + 1]!
    expect(home).toMatch(new RegExp(`^${folder}/codex-home-[0-9a-f-]{36}$`))
    expect(args).toEqual(['--flow', own('flow'), '--variant', 'baseline', '--agents', 'codex', '--condition', 'clean', '--cases', 'add-version-flag', '--concurrency', '1',
      '--timeout-s', '1500', '--spend-cap-usd', '0.30', '--codex-exec-cap', '2', '--codex-home', home, '--codex-auth', own('login/auth.json'), '--approve-harness'])
    const { PATH, HOME, TMPDIR, CLAUDE_CONFIG_DIR, CODEX_PRELOAD, TERM, ...more } = env
    expect({ PATH, HOME, TMPDIR, CLAUDE_CONFIG_DIR, CODEX_PRELOAD, TERM }).toEqual({
      PATH: `${own('bin')}:/usr/bin:/bin`, HOME: own('person'), TMPDIR: own('runs'), CLAUDE_CONFIG_DIR: own('profile'), CODEX_PRELOAD: own('preload.json'), TERM: 'dumb',
    })
    expect(Object.keys(more).filter((name) => !name.startsWith('__CF'))).toEqual([])
    expect([bin, linked, version, judge]).toEqual([['claude', 'codex'], at('cask', 'bin', 'stand-in'), '2.1.326 (Claude Code)\n', 1])
    expect([cwd, JSON.parse(state)]).toEqual([join(import.meta.dirname, '..', '..'), { engine: 'codex' }])
    // The clock is the test's, the list has nobody but the run, and what a probe is compared with is what the code holds of a stub.
    expect(preload).toEqual({
      stub: { base: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+$/), oauth: true }, waitMs: 0, log: own('log'), file: linked, clock: true, stock: STUB_STOCK,
    })
    expect([sessions, logs]).toEqual(['threads', ['pids', 'started']])
  })

  it('acts that long after the answer of the refresh, and not before', async () => {
    const acts = vi.spyOn(ChildProcess.prototype, 'kill')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const ended = stop('SIGTERM', 12, on)
    // The pass has its bound, and then the act has its time.
    await until(() => vi.getTimerCount() === 2)
    vi.advanceTimersByTime(11)
    expect(acts).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(acts.mock.calls[0]).toEqual(['SIGTERM'])
    expect((await ended).faults).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each<[string, StopName, { pass?: Codex; runner?: Runner }, (string | RegExp)[]]>([
    ['a runner that ends with another code', 'SIGTERM', { runner: { exit: 1 } }, ['the runner ended with 1']],
    ['one that ends with 0', "the case's time", { runner: { exit: 0 } }, ['the runner ended with 0']],
    ['one in a terminal that ends with another code', 'Ctrl-C', { runner: { exit: 3 } }, ['the runner ended with 3']],
    ['a row with another word', 'SIGTERM', { runner: { reason: 'SIGINT' } }, ["the case's row is not its own"]],
    ['two rows', 'SIGTERM', { runner: { twice: true } }, ["the case's row is not its own"]],
    ['a row of a runner that was killed outright', 'the runner killed outright', { runner: { early: true } }, ["the case's row is not its own"]],
    ['a runner that did not end by itself', 'SIGTERM', { runner: { dies: true } }, ['the runner ended with SIGKILL']],
    ['a runner that signals its Codex', 'SIGTERM', { runner: { kills: 'SIGKILL' } }, ['Codex did not outlive the runner', 'Codex ended with SIGKILL']],
    ['a Codex that ends with another code', 'SIGTERM', { pass: { exit: 1 } }, ['Codex ended with 1']],
    ['a Codex that does not save', 'SIGTERM', { pass: { forgets: 2 } }, ['the login is not what the server gave last']],
    ['a Codex that saves half', 'SIGTERM', { pass: { torn: 2 } }, ['the login is not what the server gave last']],
    ['a Codex that saves in place of the link', 'SIGTERM', { pass: { replaces: 2 } }, ['the login is not what the server gave last', 'the link to the login is not there']],
    ['a Codex that is refused a refresh', 'SIGTERM', { pass: { reuses: true } }, ['the login is not what the server gave last']],
    ['a runner that takes the link', 'SIGTERM', { runner: { unlinks: true } }, ['the link to the login is not there']],
    ['one that has it lead elsewhere', 'SIGTERM', { runner: { relinks: true } }, ['the link to the login is not there']],
    ['a file that is left beside the login', 'SIGTERM', { runner: { temp: '.auth-left' } }, ['a new .auth-* is beside the login']],
    ['a command that did not end with 143', 'the safe stop', { pass: { told: 0 } },
      ['direct: the call did not fail with 143', 'code mode: the call did not fail with 143']],
    ['another pid that is printed', 'the safe stop', { runner: { prints: '4242' } },
      ["direct: what was printed is not the command's pid", "code mode: what was printed is not the command's pid"]],
    ['no pid that is printed', 'the safe stop', { runner: { prints: '' } },
      ["direct: what was printed is not the command's pid", "code mode: what was printed is not the command's pid"]],
    // At the safe stop the refresh comes once the command was ended.
    ['a Codex that does not save after its command was ended', 'the safe stop', { pass: { forgets: 2 } },
      ['direct: the login is not what the server gave last', 'code mode: the login is not what the server gave last']],
    ['one that saves half then', 'the safe stop', { pass: { torn: 2 } },
      ['direct: the login is not what the server gave last', 'code mode: the login is not what the server gave last']],
    ['one that asks for no refresh then', 'the safe stop', { pass: { quits: true } }, ['direct', 'code mode'].flatMap((way) =>
      ['Codex ended with 1', 'the call did not fail with 143', 'the login is not what the server gave last'].map((fault) => `${way}: ${fault}`))],
  ])('sees %s', async (_, name, o, faults) => {
    how(o)
    // The safe stop waits for its command, and a stop of any other is a moment after a refresh.
    const { faults: seen } = name === 'the safe stop' ? await stop(name, 0, on) : await later((ms) => stop(name, ms, on))
    expect(seen).toEqual(faults)
    leaves()
  })

  it('a lock beside the login is no fault: Codex leaves one', async () => {
    how({ runner: { temp: 'auth.json.lock' } })
    expect((await stop('SIGTERM', 0, on)).faults).toEqual([])
  })

  it.each([0, 2])('a pass that ends before its case is told of by its last words: %i', async (first) => {
    how({ runner: { first } })
    expect(await why(stop('SIGTERM', 0, on))).toMatchObject({ name: 'Error', message: `the pass ended first · ${first} · the last words` })
    leaves()
  })

  it('a pass that stops itself ends all of it, and everything stays: who was in its home may be there still', async () => {
    how({ runner: { first: 6 } })
    expect(await why(stop('SIGTERM', 0, on))).toMatchObject({ name: 'Refused', exit: 6, message: 'the pass stopped itself · the last words' })
    leaves(true)
  })

  it.each<[string, Runner]>([
    ['no row for its case', { silent: true }], ['a row that says its home is foreign', { failure: 'foreign_home' }], ['two such rows', { failure: 'home_changed', twice: true }],
  ])('so does one that writes %s', async (_, runner) => {
    how({ runner })
    const error = await why(stop('SIGTERM', 0, on))
    expect(error).toBeInstanceOf(Refused)
    expect(error).toMatchObject({ exit: 6, message: expect.stringMatching(/^the pass stopped itself · /) })
    leaves(true)
  })

  it.each<[string, StopName, Runner]>([
    ['at its stop', 'SIGTERM', { plants: true }], ['before its case, which did not come', 'SIGTERM', { plants: true, first: 2 }],
    ['where what it printed is a fault', 'the safe stop', { plants: true, prints: '' }], ['where its row is a fault', 'SIGTERM', { plants: true, reason: 'time' }],
  ])("and one whose home is another's too, %s", async (_, name, runner) => {
    how({ runner })
    expect(await why(stop(name, 0, on))).toMatchObject({ name: 'Refused', exit: 6, message: 'the home has a plugins folder' })
    leaves(true)
  })

  it('and one past its time', async () => {
    how({ runner: { plants: true, deaf: true } })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const acts = vi.spyOn(ChildProcess.prototype, 'kill')
    const ended = why(stop('SIGTERM', 0, on))
    await until(() => acts.mock.calls.length === 1)
    vi.advanceTimersByTime(PASS_MS)
    await until(() => acts.mock.calls.length === 2)
    vi.advanceTimersByTime(END_MS)
    expect(await ended).toMatchObject({ name: 'Refused', exit: 6, message: 'the home has a plugins folder' })
    leaves(true)
  })

  it('and one whose home has what its runner did not stage, and nothing more', async () => {
    how({ runner: { alters: true } })
    expect(await why(stop('SIGTERM', 0, on))).toMatchObject({ name: 'Refused', exit: 6, message: 'config.toml · changed' })
    leaves(true)
  })

  it.each(['SIGTERM', 'Ctrl-C'] as const)('one whose case never asks is ended past its time, with the Codex that its mark names and its runner started: %s', async (name) => {
    how({ pass: { silent: true } })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const ended = why(stop(name, 0, on))
    const mark = (): string => {
      const [folder] = readdirSync(base)
      const home = folder && readdirSync(join(base, folder)).find((name) => name.startsWith('codex-home-'))
      return home ? readFileSync(join(base, folder!, home, '.home-mark'), 'utf8') : ''
    }
    await until(() => pids().length === 3 && mark().includes(`"pid":${pids()[2]},`))
    vi.advanceTimersByTime(PASS_MS)
    expect(await ended).toMatchObject({ message: 'it took too long' })
    // In a terminal the runner is nobody's child here: one that has not ended by then is ended by its pid.
    expect(signalled().filter((pid) => name === 'SIGTERM' || pid !== pids()[0])).toEqual([pids()[2]])
    leaves()
  })

  it('a pass past its time is ended, its Codex by its pid', async () => {
    how({ runner: { deaf: true }, pass: { stays: true } })
    const acts = vi.spyOn(ChildProcess.prototype, 'kill')
    const called = (n: number): Promise<void> => until(() => acts.mock.calls.length >= n)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const ended = why(stop('SIGTERM', 0, on))
    await called(1)
    vi.advanceTimersByTime(PASS_MS - 1)
    expect(vi.getTimerCount()).toBe(1)
    vi.advanceTimersByTime(1)
    // It is asked to end, and after that it is ended.
    await called(2)
    expect(acts.mock.calls.slice(0, 2)).toEqual([['SIGTERM'], ['SIGTERM']])
    vi.advanceTimersByTime(END_MS)
    expect(await ended).toMatchObject({ message: 'it took too long' })
    expect(acts.mock.calls[2]).toEqual(['SIGKILL'])
    expect(signalled()).toEqual([pids()[2]])
    expect(vi.getTimerCount()).toBe(0)
    // Who asks whether its runner has ended, and its Codex, has heard by the time it is let go: the end is waited for.
    const asked = acts.mock.contexts.flatMap((child, i) => (child as ChildProcess).spawnfile === '/usr/bin/perl' ? [acts.mock.results[i]!.value] : [])
    expect(asked.slice(0, -1)).toEqual([false, false])
    leaves()
  })

  describe('a Codex that the list has for a moment after its end has ended', () => {
    beforeEach(() => {
      let last: { ppid: number; start: string } | null = null
      made.ps = (said, pid) => pids().indexOf(pid) === 2 ? last = said ?? last : said
    })

    it('by itself', async () => {
      expect((await stop('SIGTERM', 0, on)).faults).toEqual([])
      leaves()
    })

    it('by its pid', async () => {
      how({ runner: { deaf: true }, pass: { stays: true } })
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const acts = vi.spyOn(ChildProcess.prototype, 'kill')
      const ended = why(stop('SIGTERM', 0, on))
      await until(() => acts.mock.calls.length === 1)
      vi.advanceTimersByTime(PASS_MS)
      await until(() => acts.mock.calls.length === 2)
      vi.advanceTimersByTime(END_MS)
      expect(await ended).toMatchObject({ message: 'it took too long' })
      expect(signalled()).toEqual([pids()[2]])
      leaves()
    })
  })

  it('what it was to do later is not done where the pass has ended by then', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const ended = why(stop('SIGTERM', PASS_MS + 1, on))
    await until(() => vi.getTimerCount() === 2)
    vi.advanceTimersByTime(PASS_MS)
    expect(await ended).toMatchObject({ message: 'it took too long' })
    expect(vi.getTimerCount()).toBe(0)
    leaves()
  })

  it('a command that does not say it began is waited for, and not for ever', async () => {
    how({ pass: { pid: '-' } })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const ended = why(stop('the safe stop', 0, on))
    await until(() => existsSync(at('cask', 'muted')))
    vi.advanceTimersByTime(20_000)
    expect(await ended).toMatchObject({ message: 'the command did not begin' })
    expect(vi.getTimerCount()).toBe(0)
    leaves()
  })

  it.each([['Ctrl-C', 'SIGINT'], ['its terminal closed', 'SIGHUP']] as const)('so is one in a terminal, and its runner that hears nothing by its pid too: %s', async (name, says) => {
    how({ runner: { deaf: true }, pass: { stays: true } })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const ended = why(stop(name, 0, on))
    await until(() => existsSync(at('runner', 'heard')) && readFileSync(at('runner', 'heard'), 'utf8') === says)
    vi.advanceTimersByTime(PASS_MS)
    expect(await ended).toMatchObject({ message: 'it took too long' })
    expect(signalled()).toEqual([pids()[0], pids()[2]])
    expect(vi.getTimerCount()).toBe(0)
    leaves()
  })

  it('a pass in a terminal that ends before its case is told of too', async () => {
    how({ runner: { first: 2 } })
    expect(await why(stop('Ctrl-C', 0, on))).toMatchObject({ message: 'the pass ended first · 2 · the last words' })
    how({ runner: { first: 6 } })
    expect(await why(stop('its terminal closed', 0, on))).toMatchObject({ exit: 6, message: 'the pass stopped itself · the last words' })
    leaves(true)
  })

  describe('signals no process it does not know', () => {
    const NO_MARK = 'the run is not in the mark'
    const NOT_ITS = "the run is not the runner's"

    /** No process was signalled by a number, and everything stays: the Codex that is not known may run still. */
    async function knowsNone(o: { pass?: Codex; runner?: Runner }, says: string, name: StopName = 'SIGTERM'): Promise<void> {
      how(o)
      // What is in the mark and goes on is waited for, and not for ever.
      const waits = o.pass?.stays || neighbours.length > 0
      if (waits) vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      let over = false
      const ended = why(stop(name, 0, on)).finally(() => { over = true })
      while (waits && !over) {
        await new Promise((done) => setImmediate(done))
        if (pids().length === 3 && !alive(pids()[0]!)) vi.advanceTimersByTime(END_MS)
      }
      expect(await ended).toMatchObject({ name: 'Refused', exit: 6, message: `a Codex of the pass may run still · ${says}` })
      expect(signalled()).toEqual([])
      // All of it is told of before that: a runner, a probe and the run, which may have only begun.
      await until(() => pids().length === 3)
      // It ends by itself, as it is answered, or with the test.
      if (o.pass?.stays) await ends(pids()[2]!)
      await overAll()
      leaves(true)
    }

    it('its run is not in the mark', () => knowsNone({ runner: { record: null } }, NO_MARK))

    it("the pid in the mark is another's by then", () => knowsNone({ runner: { record: { start: LATER } } }, NO_MARK))

    it.each([0, -1, 1])('no process has that pid: %i', (pid) => knowsNone({ runner: { record: { pid } } }, NO_MARK))

    it("the process in the mark is not the runner's", async () => {
      const { pid } = neighbour()
      await knowsNone({ runner: { record: { pid, start: psOf(pid)!.start } } }, NOT_ITS)
      expect(alive(pid)).toBe(true)
    })

    it("nor where its runner is in a terminal", async () => {
      const { pid } = neighbour()
      await knowsNone({ runner: { record: { pid, start: psOf(pid)!.start } } }, NOT_ITS, 'Ctrl-C')
      expect(alive(pid)).toBe(true)
    })

    it('a pid that is nobody to signal, whatever the list says of it', async () => {
      made.ps = (said, pid) => pid === 1 ? { ppid: pids()[0]!, start: LATER } : said
      await knowsNone({ runner: { record: { pid: 1, start: LATER } } }, 'pid 1')
    })

    it.each<[number, StopName]>([[0, 'SIGTERM'], [1, 'SIGTERM'], [1, 'Ctrl-C']])(
      'the Codex of a runner that ended by itself with %i, at %s: whose it is, is not told any more', (leaves, name) =>
        // One that ended in that moment would be in no list.
        knowsNone({ pass: { orphaned: true, stays: true }, runner: { leaves } }, NOT_ITS, name))

    it('one such that is answered has ended by itself once that is told: without a server it would go on without end', async () => {
      how({ pass: { orphaned: true }, runner: { leaves: 1 } })
      expect(await why(stop('SIGTERM', 0, on))).toMatchObject({ exit: 6, message: `a Codex of the pass may run still · ${NOT_ITS}` })
      expect([signalled(), pids().length, pids().some(alive)]).toEqual([[], 3, false])
      leaves(true)
    })

    it('a Codex the list gave no start of', async () => {
      made.ps = (said, pid) => pids().indexOf(pid) === 2 ? null : said
      await knowsNone({}, NO_MARK)
    })

    it.each<[string, (watch: ChildProcess) => null, waits?: true]>([
      ['does not know', () => null, true], ['cannot be asked of', () => { throw new Error('no') }],
      ['does not know, and whose end nobody tells of,', (watch) => {
        watch.kill()
        return null
      }],
    ])('a Codex the list %s at the end', async (_, ps, waits) => {
      how({ runner: { deaf: true }, pass: { stays: true } })
      const all: ChildProcess[] = []
      const sees = (message: unknown): void => { all.push((message as { process: ChildProcess }).process) }
      subscribe('child_process', sees)
      let late = false
      made.ps = (said, pid) => late && pids().indexOf(pid) === 2 ? ps(all.findLast(({ spawnargs }) => spawnargs.at(-1) === String(pid))!) : said
      const acts = vi.spyOn(ChildProcess.prototype, 'kill')
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const ended = why(stop('SIGTERM', 0, on))
      await until(() => acts.mock.calls.length === 1)
      late = true
      vi.advanceTimersByTime(PASS_MS)
      await until(() => acts.mock.calls.length === 2)
      vi.advanceTimersByTime(END_MS)
      if (waits) {
        await until(() => vi.getTimerCount() === 1)
        vi.advanceTimersByTime(END_MS)
      }
      const error = await ended
      unsubscribe('child_process', sees)
      const codex = pids()[2]!
      expect(error).toMatchObject({ name: 'Refused', exit: 6, message: `a Codex of the pass may run still · pid ${codex}` })
      expect([signalled(), alive(codex)]).toEqual([[], true])
      await ends(codex)
      leaves(true)
    })

    it('a Codex the list does not know at the end, which ends by itself: it is waited for', async () => {
      how({ runner: { deaf: true } })
      let late = false
      made.ps = (said, pid) => late && pids().indexOf(pid) === 2 ? null : said
      const acts = vi.spyOn(ChildProcess.prototype, 'kill')
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const ended = why(stop('SIGTERM', 0, on))
      await until(() => acts.mock.calls.length === 1)
      late = true
      vi.advanceTimersByTime(PASS_MS)
      await until(() => acts.mock.calls.length === 2)
      vi.advanceTimersByTime(END_MS)
      expect(await ended).toMatchObject({ message: 'it took too long' })
      expect(signalled()).toEqual([])
      leaves()
    })

    it("a command whose parents are a loop, which leads to no run", async () => {
      made.ps = (said, pid) => said && pids().indexOf(pid) === 3 ? { ...said, ppid: pid } : said
      expect(await why(stop('the safe stop', 0, on))).toMatchObject({ message: "the command is not the run's" })
      const command = pids()[3]!
      expect(signalled()).not.toContain(command)
      await ends(command)
      leaves()
    })

    /** Nobody was signalled by a number but its own Codex, and nothing stays. */
    async function knowsNoCommand(pid: string): Promise<void> {
      how({ pass: { pid } })
      expect(await why(stop('the safe stop', 0, on))).toMatchObject({ message: "the command is not the run's" })
      expect(signalled()).toEqual([pids()[2]])
      leaves()
    }

    it.each(['0', '-1', '-4242', '', 'x', '1.5', '1'])('a command that says its pid is %j', knowsNoCommand)

    it("a command that says it is a process that is not the run's", async () => {
      const { pid } = neighbour()
      await knowsNoCommand(String(pid))
      expect(alive(pid)).toBe(true)
    })

    it.each<[string, (said: { ppid: number; start: string }) => { ppid: number; start: string }]>([
      ['is another process', (said) => ({ ...said, start: LATER })], ['cannot be asked of', () => { throw new Error('no') }],
    ])('a command whose pid %s by the time it is to be ended', async (_, ps) => {
      const looks = new Map<number, number>()
      const commands = new Set<number>()
      made.ps = (said, pid) => {
        // A pass is a runner, a probe, a run and then the command. The runner asks in a process of its own: what is said here is
        // told to the check alone.
        if (pids().indexOf(pid) % 4 === 3) commands.add(pid)
        looks.set(pid, (looks.get(pid) ?? 0) + 1)
        return said && commands.has(pid) && looks.get(pid)! > 1 ? ps(said) : said
      }
      expect((await stop('the safe stop', 0, on)).faults).toEqual(
        ['direct: the command was gone before it could be ended', 'code mode: the command was gone before it could be ended'])
      expect(commands.size).toBe(2)
      for (const pid of commands) {
        expect(signalled()).not.toContain(pid)
        expect(alive(pid)).toBe(true)
        await ends(pid)
      }
      leaves()
    })

    it("a Codex whose pid is another's by the end of it", async () => {
      how({ runner: { silent: true }, pass: { stays: true } })
      const acts = vi.spyOn(ChildProcess.prototype, 'kill')
      let codex = 0
      made.ps = (said, pid) => {
        // Who the runner's child is, is asked once, and what it is at the end is asked again.
        if (codex === 0 && said && pids().includes(pid)) codex = pid
        else if (pid === codex && said) return { ...said, start: LATER }
        return said
      }
      expect(await why(stop('SIGTERM', 0, on))).toMatchObject({ name: 'Refused', exit: 6, message: expect.stringMatching(/^the pass stopped itself · /) })
      expect(codex).toBeGreaterThan(1)
      expect([signalled(), alive(codex)]).toEqual([[], true])
      // Nobody waits for its end any more: neither who did from its beginning, nor who asked whether it was to be ended.
      const waited = acts.mock.contexts.filter((child, i) => (child as ChildProcess).spawnargs.at(-1) === String(codex) && acts.mock.results[i]!.value === true)
      expect(waited).toHaveLength(2)
      await ends(codex)
      leaves(true)
    })
  })
})

describe('a signal to Codex in the middle of a refresh', () => {
  it('before it is saved, the login is lost: it has what the server takes no more', async () => {
    how({ direct: { unsaved: 2 } })
    expect(await killed(0, on)).toEqual({ lost: true, link: true, whole: true, signal: 'SIGKILL' })
    // A run of the control is one start.
    expect(pids()).toHaveLength(1)
    expect(signalled()).toEqual([pids()[0]])
    expect(await loss(12, on)).toBe(true)
    leaves()
  })

  it('after it is saved, it is not', async () => {
    how({ direct: { saved: 2 } })
    expect(await later((ms) => killed(ms, on))).toEqual({ lost: false, link: true, whole: true, signal: 'SIGKILL' })
    expect(await later((ms) => loss(ms, on))).toBe(false)
  })

  it('a Codex that has ended gets none, and the time of it is taken back', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    expect(await killed(5_000, on)).toEqual({ lost: false, link: true, whole: true, signal: null })
    expect(vi.getTimerCount()).toBe(0)
    vi.advanceTimersByTime(RUN_MS)
    expect(signalled()).toEqual([])
    leaves()
  })

  it('nor does one that ended in that moment, where its end is not told of yet by the list', async () => {
    how({ direct: { exit: 3 } })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const clear = vi.spyOn(globalThis, 'clearTimeout').mockImplementation(() => {})
    expect(await killed(5_000, on)).toMatchObject({ lost: false, signal: null })
    clear.mockRestore()
    // Its pid may be another's by now, whatever the list said of it before.
    vi.advanceTimersByTime(5_000)
    expect(signalled()).toEqual([])
  })

  it.each<[string, Codex, object]>([
    ['a login that is torn is not whole', { torn: 2, saved: 2 }, { whole: false }],
    ['a login that is in place of the link', { replaces: 2, saved: 2 }, { link: false }],
  ])('%s', async (_, direct, seen) => {
    how({ direct })
    expect(await later((ms) => killed(ms, on))).toMatchObject(seen)
  })

  it('a Codex that was not saved and ended by itself is no loss', async () => {
    how({ direct: { forgets: 2 } })
    expect(await killed(5_000, on)).toMatchObject({ lost: false, signal: null })
  })

  it('a login that the signal did not cost is no loss, whatever it holds', async () => {
    // Its first refresh is the one it was started with.
    how({ direct: { unsaved: 1 } })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const ended = killed(0, on)
    await until(() => pids().length > 0)
    vi.advanceTimersByTime(RUN_MS)
    expect(await ended).toMatchObject({ lost: false, signal: null })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a run that was ended past its time is no loss, though its login is an old one', async () => {
    how({ direct: { saved: 1 } })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const ended = killed(0, on)
    await until(() => pids().length > 0 && readFileSync(join(base, readdirSync(base)[0]!, 'login', 'auth.json'), 'utf8').includes('stub-refresh-1'))
    vi.advanceTimersByTime(RUN_MS)
    expect(await ended).toEqual({ lost: false, link: true, whole: true, signal: null })
  })

  it('a signal to one that ends in that moment ends no check', async () => {
    kill.mockImplementation(() => { throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' }) })
    expect(await killed(0, on)).toMatchObject({ lost: false, signal: null })
    expect(signalled()).toEqual([pids()[0]])
    // Nor the one past its time.
    how({ direct: { unsaved: 1 } })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const ended = killed(0, on)
    await until(() => pids().length > 1)
    expect(() => vi.advanceTimersByTime(RUN_MS)).not.toThrow()
    signal.call(process, pids()[1]!, 'SIGKILL')
    expect(await ended).toMatchObject({ lost: false })
  })

  it('the control asks each moment of the window in turn', async () => {
    // Each is ended before it saves, and none is a loss: its login is torn since its first refresh.
    how({ direct: { torn: 1, unsaved: 2 } })
    const set = vi.spyOn(globalThis, 'setTimeout')
    expect(await firstLoss(14, on)).toBe(0)
    expect(set.mock.calls.map(([, ms]) => ms).filter((ms) => ms !== undefined && ms <= 12)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])
    expect(signalled()).toEqual(pids())
    how({ direct: { unsaved: 2 } })
    expect(await firstLoss(14, on)).toBe(1)
  })

  it.each<[string, (said: { ppid: number; start: string } | null, n: number) => { ppid: number; start: string } | null]>([
    ["its pid is another's by then", (said, n) => n === 1 ? said : said && { ...said, start: LATER }],
    ['it is not on the list by then', (said, n) => n === 1 ? said : null],
    ['it was not on the list when it began', (said, n) => n === 1 ? null : said],
  ])('is not signalled where %s', async (_, ps) => {
    how({ direct: { exit: 0 } })
    let n = 0
    made.ps = (said) => ps(said, ++n)
    expect(await killed(0, on)).toEqual({ lost: false, link: true, whole: true, signal: null })
    expect(signalled()).toEqual([])
    leaves()
  })

  it('a run past its time is ended while it is that process, and not a moment before', async () => {
    how({ direct: { unsaved: 1 } })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const ended = killed(0, on)
    await until(() => pids().length > 0)
    vi.advanceTimersByTime(RUN_MS - 1)
    expect(signalled()).toEqual([])
    vi.advanceTimersByTime(1)
    expect(signalled()).toEqual([pids()[0]])
    // It is none of the window's.
    expect(await ended).toMatchObject({ lost: false, signal: null })
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each<[string, (said: { ppid: number; start: string } | null, n: number) => { ppid: number; start: string } | null]>([
    ['whose start the list did not give', () => null],
    ["whose pid is another's by then", (said, n) => n === 1 ? said : said && { ...said, start: LATER }],
    ['that is not on the list by then', (said, n) => n === 1 ? said : null],
  ])('a run past its time %s gets no signal, is waited for no longer, and everything stays', async (_, ps) => {
    how({ direct: { unsaved: 1 } })
    let n = 0
    made.ps = (said) => ps(said, ++n)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const ended = why(killed(0, on))
    await until(() => pids().length > 0)
    vi.advanceTimersByTime(RUN_MS + END_MS)
    const [pid] = pids() as [number]
    expect(await ended).toMatchObject({ name: 'Refused', exit: 6, message: `codex exec has not ended · pid ${pid}` })
    expect([signalled(), alive(pid)]).toEqual([[], true])
    expect(vi.getTimerCount()).toBe(0)
    await ends(pid)
    leaves(true)
  }, 20_000)

  it.each<[string, Codex]>([
    ['and ended by itself', { brings: 'another', exit: 0 }], ['and was ended', { brings: 'another', unsaved: 2 }],
    ["whatever its login's file has by then", { brings: 'another', writes: true }], ['or was refreshed first with one', { elsewhere: true }],
  ])('a run that asked with a token nobody gave ends all of it by its own word, and everything stays: %s', async (_, direct) => {
    how({ direct })
    expect(await why(killed(direct.unsaved ? 0 : 5_000, on))).toMatchObject({ name: 'Refused', exit: 6, message: 'login source' })
    leaves(true)
  })

  it('one that asked with what its login had when it began is as any', async () => {
    how({ direct: { early: true, saved: 2 } })
    expect(await later((ms) => killed(ms, on))).toEqual({ lost: false, link: true, whole: true, signal: 'SIGKILL' })
    leaves()
  })

  it('after a foreign fault everything stays', async () => {
    made.ps = (said) => {
      // As another would, in the middle of the run.
      const [folder] = readdirSync(base)
      const home = readdirSync(join(base, folder!)).find((name) => name.startsWith('codex-home-'))
      mkdirSync(join(base, folder!, home!, 'plugins'), { recursive: true })
      return said
    }
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    expect(await why(killed(5_000, on))).toMatchObject({ name: 'Refused', exit: 6, message: 'the home has a plugins folder' })
    expect(vi.getTimerCount()).toBe(0)
    expect(signalled()).toEqual([])
    leaves(true)
  })
})

describe('the check', () => {
  const lines: string[] = []
  const out = (line: string): void => { lines.push(line) }
  const names = STOPS.map((name) => `stop · ${name}`)
  beforeEach(() => { lines.length = 0 })

  /** Stand-ins for the control and the stops, which note each call: how the check puts their results together needs no
   *  real pass, and each step is tested on the stand-in processes above. */
  function steps(fires: boolean, faults: (name: StopName) => string[] = () => []) {
    const calls: string[] = []
    return {
      calls,
      loss: async () => { calls.push('control'); return fires },
      stop: async (name: StopName) => { calls.push(name); return { name, faults: faults(name) } },
    }
  }

  it('shows each stop once the control has fired', async () => {
    const { calls, ...given } = steps(true)
    const claims = await run(out, { ...on, ...given })
    expect(claims.map(({ name, shown, control }) => ({ name, shown, control }))).toEqual(names.map((name) => ({ name, shown: true, control: 'fired' })))
    expect(lines[0]).toBe('a signal to Codex, the control · fired')
    expect(calls).toEqual(['control', ...STOPS])
    expect(lines.slice(1)).toEqual(STOPS.map((name) => `${name} · ${name === 'the safe stop' ? 'two passes' : 'a pass'}`))
    leaves()
  })

  it('none is shown where the control did not fire, in as many runs as it may make', async () => {
    const { calls, ...given } = steps(false)
    const claims = await run(out, { ...on, ...given, losses: 3 })
    expect(calls).toEqual(['control', 'control', 'control', ...STOPS])
    expect(claims.map(({ name, shown, control }) => ({ name, shown, control }))).toEqual(names.map((name) => ({ name, shown: false, control: 'not fired' })))
    expect(lines[0]).toBe('a signal to Codex, the control · not fired')
  })

  it('a stop with a fault is not shown, and says which', async () => {
    const clean: string[] = ['SIGTERM', 'the runner killed outright', 'the safe stop']
    const { calls, ...given } = steps(true, (name) => clean.includes(name) ? [] : ["the case's row is not its own"])
    const claims = await run(out, { ...on, ...given })
    expect(claims.filter(({ shown }) => shown).map(({ name }) => name)).toEqual(['stop · SIGTERM', 'stop · the runner killed outright', 'stop · the safe stop'])
    expect(claims[0]).toMatchObject({ control: 'fired', detail: "the case's row is not its own" })
    expect(calls).toEqual(['control', ...STOPS])
  })

  it('none is shown with a Codex that does not save', async () => {
    const { calls, ...given } = steps(true, () => ['the login is not what the server gave last'])
    expect((await run(out, { ...on, ...given })).map(({ name, shown, control }) => ({ name, shown, control }))).toEqual(names.map((name) => ({ name, shown: false, control: 'fired' })))
    expect(calls).toEqual(['control', ...STOPS])
  })

  it('begins nothing it has no time for', async () => {
    expect(await why(run(out, { ...on, until: performance.now() + 1_000 }))).toMatchObject({ message: 'no time is left' })
    expect([pids(), readdirSync(base)]).toEqual([[], []])
    // The runs of the control fit, and a pass does not.
    how({ direct: { unsaved: 2 } })
    expect(await why(run(out, { ...on, until: performance.now() + RUN_MS + 5_000 }))).toMatchObject({ message: 'no time is left' })
    expect(existsSync(at('runner', 'started.json'))).toBe(false)
    leaves()
  })

  it('has an end of its own where nobody gives it one', async () => {
    how({ direct: { unsaved: 2 } })
    // It is asked at each pass: the clock is let past its end once the control has run.
    const { now } = performance
    let late = 0
    vi.spyOn(performance, 'now').mockImplementation(() => now.call(performance) + late)
    const ended = why(run((line) => { if (line.startsWith('a signal')) late = 270_000 }, on))
    expect(await ended).toMatchObject({ message: 'no time is left' })
    expect(existsSync(at('runner', 'started.json'))).toBe(false)
  })

  it('asks for the time of each pass of the safe stop', async () => {
    let late = 0
    const { now } = performance
    vi.spyOn(performance, 'now').mockImplementation(() => now.call(performance) + late)
    const ended = why(stop('the safe stop', 0, { ...on, until: performance.now() + 60_000 }))
    await until(() => existsSync(at('runner', 'started.json')))
    late = 60_000
    expect(await ended).toMatchObject({ message: 'no time is left' })
    expect(pids()).toHaveLength(4)
    leaves()
  })
})

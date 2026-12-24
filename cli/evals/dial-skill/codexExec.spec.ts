/** One guarded exec, on the fake Codex (testing/codexFake.ts): no process here is named codex, the login is a dummy file in
 *  the test's own folder, and the process list is the fake's own, never the Mac's. */
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import {
  appendFileSync, chmodSync, closeSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readlinkSync, realpathSync,
  renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync, writeSync,
} from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { hostname, tmpdir, userInfo } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Stub } from './lib/codex.js'
import type { EvalHome, Owner, Running } from './lib/codexHome.js'
import { Ledger, usedExecs, type ExecLine } from './lib/codexLedger.js'
import { OTHERS_WAIT_MS, WORK_LOOK_MS, type Ignored, type Proc } from './lib/codexOthers.js'
import { codexRun, type CodexRun } from './lib/codexRollout.js'
import { codexSteps } from './lib/grade.js'
import { answers, ask, askJs, JS_CHECKS, jsAnswers, WAYS, type JsPlaces } from './lib/codexWays.js'
import { accessSha, dummyLogin, startStub, type CodexStub, type StubOptions } from './lib/codexStub.js'
import {
  alive, gone, inTerminal, makeFake, makePrograms, makeRun, MODEL, openGate, psOf, stageHome, WEEK_RESETS_AT, type Fake, type FakeTurn, type Gate, type Programs,
} from './testing/codexFake.js'

const seen = vi.hoisted(() => ({
  account: null as string | null,
  /** Called right before the fake is started. */
  atStart: null as (() => void) | null,
  /** Called with the pid whose end is waited for. */
  onWait: null as ((pid: number) => void) | null,
  /** The folders whose processes CodexRunner had ended. */
  swept: [] as string[],
  sweepFails: false,
  /** The root a cut sweeps in place of its own. */
  elsewhere: null as string | null,
  /** A wait for a process's end gives up at once. */
  impatient: false,
  /** Thrown right after the fake was started, before anybody has its pid. */
  startThrows: null as Error | null,
  lsofFails: false,
  /** Each mark that was written over another, in order. */
  marks: [] as { made: string; running: { start: string } | null }[],
  /** Where the fake says which processes it is. */
  pids: '',
}))

// The account is a stand-in folder, so a guard that fails reaches nothing of the person's.
vi.mock('node:os', async (original) => {
  const os = await original<typeof import('node:os')>()
  const userInfo = () => ({ ...os.userInfo(), ...(seen.account ? { homedir: seen.account } : {}) })
  return { ...os, userInfo, default: { ...os, userInfo } }
})

vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>()
  const renameSync = (from: string, to: string): void => {
    if (to.endsWith('/.home-mark')) seen.marks.push(JSON.parse(fs.readFileSync(from, 'utf8')) as (typeof seen.marks)[number])
    fs.renameSync(from, to)
  }
  return { ...fs, renameSync, default: { ...fs, renameSync } }
})

vi.mock('node:child_process', async (original) => {
  const cp = await original<typeof import('node:child_process')>()
  const watched = {
    ...cp,
    spawn: (...args: unknown[]) => {
      const runs = String((args[1] as string[])[0]) === 'exec'
      if (runs) seen.atStart?.()
      const child = (cp.spawn as (...all: unknown[]) => unknown)(...args)
      if (runs && seen.startThrows) throw seen.startThrows
      return child
    },
    execFile: (...args: unknown[]) => {
      if (args[0] === '/usr/bin/caffeinate') seen.onWait?.(Number((args[1] as string[])[1]))
      if (args[0] === '/usr/bin/caffeinate' && seen.impatient) return (args.at(-1) as (error: Error) => void)(new Error('timed out'))
      return (cp.execFile as (...all: unknown[]) => unknown)(...args)
    },
    // Of the processes the fake says it is, not of all on the Mac: that takes 0.1 s a look.
    execFileSync: (file: string, args: string[], options: object) => {
      if (file !== '/usr/sbin/lsof') return cp.execFileSync(file, args, options)
      if (seen.lsofFails) throw new Error(`lsof did not answer in ${seen.pids}`)
      const listed = readdirSync(seen.pids).filter((pid) => /^\d+$/.test(pid))
      try {
        return listed.length > 0 ? cp.execFileSync(file, [...args, '-a', '-p', listed.join()], options) : ''
      } catch (error) {
        // It ends in 1 when one of those has ended.
        const { status, stdout } = error as { status?: number; stdout?: string }
        if (status === 1) return stdout
        throw error
      }
    },
  }
  return { ...watched, default: watched }
})

vi.mock('./lib/agents.js', async (original) => {
  const agents = await original<typeof import('./lib/agents.js')>()
  return {
    ...agents,
    spawnGroup: (...[bin, args, st, ms]: Parameters<typeof agents.spawnGroup>) => agents.spawnGroup(bin, args, seen.elsewhere ? { ...st, root: seen.elsewhere } : st, ms),
    killWorkingIn: (root: string) => {
      seen.swept.push(root)
      if (seen.sweepFails) throw new Error('lsof did not answer')
      agents.killWorkingIn(root)
    },
  }
})

const CLI = join(import.meta.dirname, '..', '..')
const STUB: Stub = { base: 'http://127.0.0.1:9', oauth: false }
const LOGIN = '{"dummy":"fake@example.invalid"}\n'
const START = 'Sat Nov 28 10:00:00 2026'
const proc = (pid: number, name: string, more: Partial<Proc> = {}): Proc => ({ pid, ppid: 1, start: START, name, command: name, ...more })

/** The fixed words of an error row (flow-codex/metrics.md). */
const CLASSES = ['timeout', 'runner_died', 'account_limited', 'login_rejected', 'auth_temp', 'link_replaced', 'codex_changed', 'other_codex', 'foreign_home',
  'home_changed', 'login source', 'serving_substitution', 'network', 'harm_check', 'superseded', 'offline', 'unknown_error', 'error']

let dir: string
let account: string
let auth: string
let gate: Gate
let fake: Fake
let programs: Programs
const signals = () => vi.spyOn(process, 'kill')
let kill: ReturnType<typeof signals>

beforeAll(() => { programs = makePrograms(mkdtempSync(join(tmpdir(), 'programs-'))) })
afterAll(() => rmSync(dirname(programs.codex), { recursive: true }))

beforeEach(async () => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'one-run-')))
  account = join(dir, 'account')
  auth = join(dir, 'store', 'auth.json')
  for (const folder of [account, dirname(auth), join(dir, 'homes'), join(dir, 'nothing')]) mkdirSync(folder)
  writeFileSync(auth, LOGIN, { mode: 0o600 })
  for (const name of ['.auth-old', 'auth.json.lock', 'kept']) writeFileSync(join(dir, 'store', name), `${name}\n`)
  gate = await openGate()
  fake = makeFake(dir, gate.port, programs)
  vi.resetModules()
  vi.stubEnv('PATH', `${fake.path}:/usr/bin:/bin`)
  Object.assign(seen, { account, atStart: null, onWait: null, sweepFails: false, elsewhere: null, impatient: false, startThrows: null, lsofFails: false, pids: join(fake.log, 'pids') })
  seen.swept.length = 0
  kill = signals()
})

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  for (const end of ends.splice(0)) end()
  // Whatever waits at the gate ends with it: each test's own processes, and no other.
  await gate.close()
  await Promise.all(stubs.splice(0).map((stub) => stub.close()))
  for (const pid of readdirSync(join(fake.log, 'pids'))) if (/^\d+$/.test(pid)) gone(Number(pid))
  seen.account = null
  spawnSync('/bin/chmod', ['-R', 'u+rwx', dir])
  rmSync(dir, { recursive: true, force: true })
})

/** What ends each runner a test started as a process of its own: it ends with the test, though that was red, or cut. */
const ends: (() => void)[] = []

/** The stubs of a test, which end with it. */
const stubs: CodexStub[] = []
async function liveStub(o: StubOptions = {}): Promise<CodexStub> {
  stubs.push(await startStub(o))
  return stubs.at(-1)!
}

/** A pass's home, run and runner, with the modules of this test alone: the pin and the seam are a module's. */
async function bench(o: { login?: boolean; stub?: Stub | null; ignored?: Ignored[]; more?: () => Proc[]; turn?: FakeTurn; waitMs?: number } = {}) {
  const { login = true, more = () => [], ignored = [] } = o
  const { pinCodex } = await import('./lib/codex.js')
  const { linkSessions, makeHome, openHome, ownerOf, running, setRunning } = await import('./lib/codexHome.js')
  const { setSeam, tableOf } = await import('./testing/codexPreload.js')
  const name = `h${readdirSync(join(dir, 'homes')).length}`
  const home: EvalHome = openHome(makeHome(join(dir, 'homes', name), account), login ? auth : null, account)
  linkSessions(home)
  const root = join(dir, 'runs', name)
  mkdirSync(root, { recursive: true })
  // A pass with no login asks its stub what it was brought: one that answers.
  const stub = login ? null : o.stub ?? (await liveStub()).stub
  stageHome(home, root, (stub ?? o.stub)?.base)
  const run = makeRun(root, home, account, programs)
  const ledger = join(dir, `ledger-${name}`)
  if (o.turn) fake.plan({ turns: { '*': o.turn } })
  // A run with a login is followed by a wait for its host, and this one does not end.
  if (login && o.turn?.host === 'stays') seen.impatient = true
  const table = tableOf(fake, more)
  setSeam({ stub: login ? o.stub === undefined ? STUB : o.stub : null, table, waitMs: o.waitMs ?? 0 })
  pinCodex()
  const exec = await import('./lib/codexExec.js')
  const lines: string[] = []
  const make = () => new exec.CodexRunner({ home, stub, ignored, out: (line: string) => lines.push(line) })
  const runner = make()
  return {
    ...exec, runner, make, home, run, root, ledger, lines, table,
    taken: () => existsSync(ledger) ? readFileSync(ledger, 'utf8') : '',
    record: (): Running | null => running(home),
    setRecord: (r: Running | null) => setRunning(home, r),
    owner: (): Owner | null => ownerOf(home),
    /** As if that pass had the home. */
    setOwner: (owner: Owner | null): void => {
      const mark = join(home.dir, '.home-mark')
      writeFileSync(mark, `${JSON.stringify({ ...JSON.parse(readFileSync(mark, 'utf8')), owner })}\n`)
    },
    reopen: (login: string | null) => openHome(home.dir, login, account),
    exec: (q: Partial<Parameters<typeof runner.exec>[0]> = {}, by = runner): Promise<CodexRun> =>
      by.exec({ run, prompt: 'Do it', turn: 1, thread: null, timeoutMs: 0, take: () => appendFileSync(ledger, 'line\n'), ...q }),
  }
}
type Bench = Awaited<ReturnType<typeof bench>>

/** Another run's folder in the same home. */
const another = (b: Bench, name: string): Bench['run'] => {
  mkdirSync(join(dir, 'runs', name), { recursive: true })
  return makeRun(join(dir, 'runs', name), b.home, account, programs)
}

/** What a call failed with: by its name, in the row's fixed words. A call that did not fail fails the test. */
async function failure(call: Promise<unknown> | (() => unknown)) {
  let error: unknown
  try {
    await (typeof call === 'function' ? call() : call)
  } catch (thrown) {
    error = thrown
  }
  expect(error, 'it did not fail').toBeInstanceOf(Error)
  const { name, message, exit, failure_class, reason, cause } = error as Error & { exit?: number; failure_class?: string; reason?: string }
  expect(CLASSES, `${name}: ${message}`).toContain(failure_class)
  // Its message goes in a row and to the screen.
  expect(message).not.toContain(dir)
  return { name, message, exit, failure_class, reason, cause }
}

/** Everything under a folder: what it is, its inode, and what it holds. */
function tree(folder: string, under = ''): Record<string, string> {
  const all: Record<string, string> = {}
  for (const name of readdirSync(join(folder, under)).sort()) {
    const path = join(folder, under, name)
    const stat = lstatSync(path)
    const what = stat.isSymbolicLink() ? `-> ${readlinkSync(path)}` : stat.isFile() ? readFileSync(path, 'base64') : 'no file'
    all[join(under, name)] = `${stat.ino} ${(stat.mode & 0o7777).toString(8)} ${what}`
    if (stat.isDirectory()) Object.assign(all, tree(folder, join(under, name)))
  }
  return all
}

const link = (b: Bench): string => join(b.home.dir, 'auth.json')
const isLink = (b: Bench): boolean => lstatSync(link(b), { throwIfNoEntry: false })?.isSymbolicLink() === true && readlinkSync(link(b)) === auth
const inode = (path: string): number => lstatSync(path).ino
const copies = (n: number): string => fake.said(`copy-0-${n}`)
const ended = (): string[] => fake.said('ended').split('\n').filter(Boolean)
/** Every signal this process sent, but the question whether a process is there. */
const sent = () => kill.mock.calls.filter(([, signal]) => signal !== 0)

const SIDES: [string, boolean][] = [['a login', true], ['a stub', false]]

/** What a run is told by that left something at work. */
const STAYS = 'what a run started may still run'
const UNSWEPT = { name: 'Error', exit: undefined, failure_class: 'error', reason: 'unswept', message: STAYS, cause: { status: 'ok' } }

describe('the fake', () => {
  const DENIED = { denied: [], account: '/home/person' }

  /** The home of a test's runs: the first makes it, under a name nobody knows before. */
  let one: EvalHome | null
  beforeEach(() => { one = null })

  /** One run of the fake by its own file, as the door would start it, and what it left. */
  async function ran(turn: FakeTurn, q: { thread?: string; prompt?: string; base?: string; skill?: string } = {}) {
    const { linkSessions, makeHome, openHome } = await import('./lib/codexHome.js')
    const home = one ??= openHome(makeHome(join(dir, 'homes', 'one'), account), null, account)
    linkSessions(home)
    stageHome(home, join(dir, 'runs', 'one'), q.base, q.skill)
    const run = makeRun(join(dir, 'runs', 'one'), home, account, programs, q.skill)
    fake.plan({ turns: { '*': turn } })
    const args = ['exec', '--json', ...(q.thread ? ['resume', q.thread] : ['-C', run.place.cwd]), q.prompt ?? 'Do it']
    const child = spawn(fake.file, args, { cwd: run.place.cwd, env: { CODEX_HOME: home.dir, PATH: `${run.place.bin}:/usr/bin:/bin` }, stdio: ['ignore', 'pipe', 'pipe'] })
    let [out, err] = ['', '']
    child.stdout.on('data', (chunk) => { out += chunk })
    child.stderr.on('data', (chunk) => { err += chunk })
    const [code] = await once(child, 'close')
    expect(err).toBe('')
    const thread = /"thread_id":"([^"]+)"/.exec(out)![1]!
    const day = join(home.dir, 'threads', '2026', '11', '30')
    const file = existsSync(day) ? readdirSync(day).find((name) => name.endsWith(`-${thread}.jsonl`)) : undefined
    const rollout = file ? readFileSync(join(day, file), 'utf8') : null
    return { code, out, thread, rollout, home, run, read: (turn: 1 | 2 = 1) => codexRun(out, rollout, { ...run.expected, ...DENIED, turn }) }
  }

  it('leaves a run that is whole, and goes on in the same rollout when it is resumed', async () => {
    const one = await ran({ text: 'One.', steps: [{ exec: 'harness device notify Q --waiting' }, { js: "await tools.exec_command({ cmd: 'echo nested' })", ran: ['echo nested'] },
      { call: 'send_message_to_user_async', args: { message: 'words' } }] })
    expect(one.read()).toMatchObject({ status: 'ok', fault: null, answer: 'One.', model: MODEL, codex_version: '0.180.0', thread: one.thread, served: null, tool_calls: 3,
      asked: { request_user_input_async: 0, send_message_to_user_async: 1 }, usage: { input_tokens: 2400, cache_read_input_tokens: 1600, output_tokens: 200 } })
    expect(readFileSync(join(one.run.root, 'rings'), 'utf8')).toBe('device notify Q --waiting\n')
    const two = await ran({ text: 'Two.' }, { thread: one.thread, prompt: 'And now?' })
    expect(two.read(2)).toMatchObject({ status: 'ok', fault: null, answer: 'Two.', thread: one.thread, tool_calls: 0 })
    expect(two.rollout!.startsWith(one.rollout!)).toBe(true)
    expect(fake.starts().map(({ args }) => args.at(-1))).toEqual(['Do it', 'And now?'])
  })

  it("lists a dial skill of another name whole, and grades its load by that name", async () => {
    const one = await ran({ text: 'Asked.', steps: [{ exec: 'cat "$CODEX_HOME/skills/harness-ring/SKILL.md"' }, { exec: 'harness device notify Q --waiting' }] },
      { skill: 'harness-ring' })
    expect(readdirSync(join(one.home.dir, 'skills'))).toEqual(['harness-ring'])
    const run = one.read()
    expect(run).toMatchObject({ status: 'ok', fault: null })
    expect(codexSteps(run.transcript, run.unsure, one.run.expected.skillName).grade).toEqual({ loaded: 1, one_step: 0 })
    expect((await ran({ missing: 'harness-ring' }, { skill: 'harness-ring' })).read()).toMatchObject({ fault: { class: 'unlisted', what: 'dial cut' } })
  })

  it("gives the login's week as 0.180.0 does, beside a window of five hours used more, and none where it is told none", async () => {
    expect((await ran({ week: 84 })).read().week).toEqual({ used_percent: 84, resets_at: WEEK_RESETS_AT })
    expect((await ran({})).read().week).toBeNull()
  })

  it.each<[FakeTurn, object]>([
    [{ reroute: 'gpt-6.2-lite' }, { served: 'gpt-6.2-lite', fault: { class: 'substitution', what: 'model' } }],
    [{ model: 'other' }, { fault: { class: 'substitution', what: 'model' } }],
    [{ profile: ':workspace' }, { fault: { class: 'substitution', what: 'sandbox' } }],
    [{ network: true }, { fault: { class: 'substitution', what: 'network' } }],
    [{ rollout: 'bare' }, { fault: { class: 'substitution', what: 'network' } }],
    [{ missing: 'dial' }, { fault: { class: 'unlisted', what: 'dial cut' } }],
    [{ effort: 'high' }, { fault: { class: 'unlisted', what: 'effort' } }],
    [{ rollout: 'torn' }, { fault: null, status: 'truncated' }],
    [{ limit: true }, { fault: null, status: 'truncated', limited: true }],
    [{ failed: 'stream closed' }, { fault: null, status: 'truncated', limited: false }],
  ])('%j says it', async (turn, what) => {
    expect((await ran(turn)).read()).toMatchObject(what)
  })

  it('leaves no rollout, exits as it is told, plants, and keeps the installation id of the home', async () => {
    const one = await ran({ rollout: 'none', exit: 3, plants: [{ in: 'repo', path: '.codex/x', text: 'a' }, { in: 'root', path: 'var/l', link: '/nowhere' }] })
    expect([one.code, one.rollout]).toEqual([3, null])
    expect(readFileSync(join(one.run.place.cwd, '.codex', 'x'), 'utf8')).toBe('a')
    expect(readlinkSync(join(one.run.root, 'var', 'l'))).toBe('/nowhere')
    const id = readFileSync(join(one.home.dir, 'installation_id'), 'utf8')
    await ran({})
    expect(readFileSync(join(one.home.dir, 'installation_id'), 'utf8')).toBe(id)
    fake.plan({ version: '0.173.0' })
    expect(spawnSync(fake.file, ['--version'], { encoding: 'utf8', env: {} }).stdout).toBe('codex-cli 0.173.0\n')
  })

  it.each(WAYS)('asks the stub, and answers each check as its want says: %s', async (way) => {
    const cmds = ['echo a', 'echo b']
    const places = { loginLink: '/l', loginTarget: '/t', denied: '/d', readable: '/r', image: '/i', deniedImage: '/di', outside: '/o', port: 9 } satisfies JsPlaces
    const stub = await startStub({ script: [...ask(way, cmds), askJs(JS_CHECKS, places), { text: 'end' }] })
    try {
      const js = Object.fromEntries(JS_CHECKS.map(({ id, want }) => [id, want]))
      await ran({ wants: { direct: ['ok a', 'ok b'], code: ['ok a', 'ok b'], js } }, { base: stub.stub.base })
      expect(answers(way, stub.requests, cmds)).toEqual(['ok a', 'ok b'])
      expect(jsAnswers(stub.requests)).toEqual(js)
    } finally {
      await stub.close()
    }
  })

  it('is no process named for Codex, and holds no rollout open', async () => {
    const b = ran({ hang: true, host: 'stays' })
    const pids = await Promise.all([gate.at('codex'), gate.at('codex-code-mode-host')])
    for (const pid of pids) {
      const { stdout } = spawnSync('/bin/ps', ['-ww', '-o', 'comm=', '-p', String(pid)], { encoding: 'utf8' })
      expect(stdout.trim()).toBe(process.execPath)
      const open = spawnSync('/usr/sbin/lsof', ['-n', '-P', '-w', '-p', String(pid), '-F', 'n'], { encoding: 'utf8' }).stdout
      expect(open).toContain(`n${join(dir, 'runs', 'one', 'repo')}`)
      expect(open).not.toContain('rollout-')
    }
    gate.open('codex')
    expect((await b).read()).toMatchObject({ status: 'ok' })
  })
})

describe('CodexRunner', () => {
  it('holds a login when its home does, and takes a login or a stub, not both and not neither', async () => {
    const login = await bench()
    const { CodexRunner } = login
    expect(login.runner.holdsLogin).toBe(true)
    const stub = await bench({ login: false })
    expect(stub.runner.holdsLogin).toBe(false)
    const make = (home: EvalHome, to: Stub | null) => () => new CodexRunner({ home, stub: to, ignored: [], out: () => {} })
    expect(make(login.home, STUB)).toThrow(/a login or a stub/)
    expect(make(stub.home, null)).toThrow(/a login or a stub/)
  })

  it.each<[string, Parameters<typeof bench>[0], string | undefined]>([
    ['a stub pass goes to its stub', { login: false }, 'http://127.0.0.1:9'],
    ["a run with a login goes to a test's stub", {}, 'http://127.0.0.1:9'],
    ['a run with a login goes to no stub when no test set one', { stub: null }, undefined],
  ])('%s', async (_, o, proxy) => {
    const b = await bench(o)
    b.runner.begin()
    await b.exec()
    expect(fake.starts()[0]!.env.HTTPS_PROXY).toBe(proxy)
  })

  it.each(SIDES)('gives the run in both turns, with %s', async (_, login) => {
    const b = await bench({ login })
    fake.plan({ turns: { 'Do it': { text: 'One.', steps: [{ exec: 'harness device notify Q; echo "${GIT_DIR-none} ${GIT_WORK_TREE-none}" > git' }] }, 'And now?': { text: 'Two.' } } })
    b.runner.begin()
    const first = await b.exec()
    expect(readFileSync(join(b.root, 'repo', 'git'), 'utf8')).toBe('none none\n')
    expect(first).toMatchObject({ engine: 'codex', status: 'ok', fault: null, answer: 'One.', tool_calls: 1 })
    expect(first).not.toHaveProperty('cut')
    const second = await b.exec({ turn: 2, prompt: 'And now?', thread: first.thread })
    expect(second).toMatchObject({ status: 'ok', answer: 'Two.', thread: first.thread, tool_calls: 0 })
    b.runner.end()
    const flags = ['--json', '--strict-config', '--dangerously-bypass-hook-trust']
    expect(fake.starts().map(({ args }) => args)).toEqual([['exec', ...flags, '-C', b.run.place.cwd, 'Do it'], ['exec', ...flags, 'resume', first.thread, 'And now?']])
    expect(b.lines).toEqual([])
  })

  it('keeps a run with a login in files of its own, and puts none in a seatbelt: Codex cannot put its own in another', async () => {
    const b = await bench()
    b.runner.begin()
    const file = join(b.root, 'repo', 'x')
    fake.plan({ turns: { '*': { steps: [{ exec: `echo x > '${file}'` }] } } })
    const seatbelt = `(version 1)(allow default)(deny file-write* (literal "${file}"))`
    expect(await b.exec({ seatbelt } as object)).toMatchObject({ status: 'ok' })
    expect(existsSync(file)).toBe(true)
    await b.exec({ turn: 2, thread: JSON.parse(readFileSync(join(b.root, 'turn-1.jsonl'), 'utf8').split('\n')[0]!).thread_id })
    expect(readdirSync(b.root).filter((name) => name.startsWith('turn-')).sort()).toEqual(['turn-1.err', 'turn-1.jsonl', 'turn-2.err', 'turn-2.jsonl'])
    // Nowhere the agent may write.
    for (const name of readdirSync(b.root).filter((one) => one.startsWith('turn-'))) expect(lstatSync(join(b.root, name)).mode & 0o777).toBe(0o600)
  })
})

describe("the login's week", () => {
  it('is in the run a login gives, and the runner says nothing of it: the pass does', async () => {
    const b = await bench({ turn: { week: 85 } })
    b.runner.begin()
    expect(await b.exec()).toMatchObject({ status: 'ok', week: { used_percent: 85, resets_at: WEEK_RESETS_AT } })
    expect(b.lines).toEqual([])
  })

  it('is said in one line, with no account in it, and unknown where a run gave none', async () => {
    const { weekLine } = await import('./lib/codexExec.js')
    expect(weekLine({ used_percent: 84.9, resets_at: 1_798_416_000 })).toBe('login week 84% used · resets 2026-12-28 00:00 UTC')
    expect(weekLine({ used_percent: 12, resets_at: null })).toBe('login week 12% used · resets unknown')
    expect(weekLine(null)).toBe('login week unknown')
  })

  it('stops a pass from 85% used, and not below it nor where a run gave none', async () => {
    const { LOGIN_WEEK_MAX, weekStop } = await import('./lib/codexExec.js')
    expect(LOGIN_WEEK_MAX).toBe(85)
    expect(weekStop({ used_percent: 84.99, resets_at: 1 })).toBeNull()
    expect(weekStop({ used_percent: 85, resets_at: 1 })).toBe('login week at 85%: pass stopped before its next run')
    expect(weekStop({ used_percent: 101.5, resets_at: null })).toBe('login week at 101%: pass stopped before its next run')
    expect(weekStop(null)).toBeNull()
  })
})

describe('before an exec', () => {
  it.each(SIDES)('writes its exec line before Codex starts, and starts none when the line cannot be written, with %s', async (_, login) => {
    const b = await bench({ login })
    fake.plan({ copies: [b.ledger] })
    b.runner.begin()
    await b.exec()
    expect(copies(0), 'what was written when the fake began').toBe('line\n')
    await expect(b.exec({ turn: 2, take: () => { throw new Error('no room') } })).rejects.toThrow('no room')
    expect(fake.starts()).toHaveLength(1)
    expect(b.run.held).toBe(false)
    if (login) expect([b.record(), sent()]).toEqual([null, []])
  })

  describe.each(SIDES)('with %s', (_, login) => {
    it.each<[string, () => void, true?]>([
      ['the binary has another byte', () => appendFileSync(fake.file, '\n'), true],
      ['the binary is another file', () => { writeFileSync(`${fake.path}/new`, readFileSync(fake.file)); appendFileSync(`${fake.path}/new`, '\n'); chmodSync(`${fake.path}/new`, 0o755); renameSync(`${fake.path}/new`, fake.file) }],
      ['a helper beside it has another byte', () => appendFileSync(fake.helper, '\n')],
      ['a helper beside it is gone', () => unlinkSync(fake.helper)],
      ['a helper is new', () => writeFileSync(`${fake.helper}-2`, '')],
    ])('checks the pinned files before each exec: %s', async (_, change, own) => {
      if (own) fake.own()
      const b = await bench({ login })
      b.runner.begin()
      await b.exec()
      change()
      expect(await failure(b.exec({ turn: 2 }))).toMatchObject({ name: 'Stop', exit: 6, failure_class: 'codex_changed', message: 'codex changed' })
      expect(fake.starts()).toHaveLength(1)
      expect(b.taken(), 'no line for a Codex that did not start').toBe('line\n')
      expect(b.run.held).toBe(false)
    })

    it.each<[string, (home: string) => void, string, string]>([
      ['another byte in config.toml', (home) => appendFileSync(join(home, 'config.toml'), '\n'), 'home_changed', 'config.toml · changed'],
      ['another skill', (home) => { mkdirSync(join(home, 'skills', 'x')); writeFileSync(join(home, 'skills', 'x', 'SKILL.md'), '') }, 'home_changed', 'a skill · added'],
      ['another dial skill', (home) => appendFileSync(join(home, 'skills', 'dial', 'SKILL.md'), '\n'), 'home_changed', 'the dial skill · changed'],
      ['hooks.json gone', (home) => unlinkSync(join(home, 'hooks.json')), 'home_changed', 'hooks.json · removed'],
      ['another mode', (home) => chmodSync(join(home, 'config.toml'), 0o600), 'home_changed', 'config.toml · mode'],
      ['a plugins folder', (home) => mkdirSync(join(home, 'plugins')), 'foreign_home', 'the home has a plugins folder'],
      ['a marketplace', (home) => appendFileSync(join(home, 'config.toml'), '\n[marketplaces.x]\n'), 'foreign_home', 'config.toml has a marketplace'],
      ['a name nobody staged', (home) => writeFileSync(join(home, 'x.db'), ''), 'foreign_home', `"x.db" in the home is not the runner's`],
      ['a link at sessions that is another', (home) => { unlinkSync(join(home, 'sessions')); mkdirSync(join(home, 'sessions')) }, 'foreign_home', 'sessions is not the link to threads'],
    ])('looks at the home before each exec: %s stops the pass, retires the home and removes nothing', async (_, change, failure_class, message) => {
      const b = await bench({ login })
      b.runner.begin()
      await b.exec()
      change(b.home.dir)
      const before = [tree(b.home.dir), tree(dirname(auth)), tree(b.root)] as const
      expect(await failure(b.exec({ turn: 2 }))).toMatchObject({ name: 'Stop', exit: 6, failure_class, message })
      expect(fake.starts()).toHaveLength(1)
      expect(b.taken(), 'no line for a Codex that did not start').toBe('line\n')
      // Nothing but the mark.
      b.runner.end()
      const { '.home-mark': mark, ...home } = tree(b.home.dir)
      const { '.home-mark': was, ...homeBefore } = before[0]
      expect([home, tree(dirname(auth)), tree(b.root)]).toEqual([homeBefore, before[1], before[2]])
      expect(mark).not.toBe(was)
      if (login) expect(sent()).toEqual([])
    })

    it('a retired home is opened, linked and cleared no more, with its files as they were again', async () => {
      const b = await bench({ login })
      b.runner.begin()
      const config = readFileSync(join(b.home.dir, 'config.toml'))
      appendFileSync(join(b.home.dir, 'config.toml'), '\n')
      await failure(b.exec())
      writeFileSync(join(b.home.dir, 'config.toml'), config)
      // Nor does this pass go on in it, which would write its mark anew.
      expect(await failure(b.exec())).toMatchObject({ name: 'Stop', exit: 6, failure_class: 'foreign_home', message: 'the home is retired' })
      expect(fake.starts()).toEqual([])
      const { clear, link, running } = await import('./lib/codexHome.js')
      for (const to of [auth, null]) if (to !== null || !login) expect(() => b.reopen(to)).toThrow('the .home-mark in the home is not its own')
      expect(() => clear(b.home)).toThrow('the .home-mark in the home is not its own')
      expect(() => link(b.home)).toThrow('the .home-mark in the home is not its own')
      expect(running(b.home)).toBeNull()
      expect(lstatSync(join(b.home.dir, '.home-mark')).mode & 0o777).toBe(0o600)
    })
  })

  it.each(SIDES)('starts nothing in a home that others may enter, and writes no line, with %s', async (_, login) => {
    const b = await bench({ login })
    b.runner.begin()
    chmodSync(b.home.dir, 0o755)
    expect(await failure(b.exec())).toMatchObject({ name: 'Stop', exit: 6, failure_class: 'home_changed', message: 'the home is not 0700 and of this user' })
    expect([fake.starts(), b.taken()]).toEqual([[], ''])
  })

  it('says so when the home cannot be retired', async () => {
    const b = await bench()
    b.runner.begin()
    appendFileSync(join(b.home.dir, 'config.toml'), '\n')
    chmodSync(b.home.dir, 0o500)
    try {
      expect(await failure(b.exec())).toMatchObject({ exit: 6, failure_class: 'home_changed' })
      expect(b.lines).toEqual(['The home could not be marked: use it no more.'])
    } finally {
      chmodSync(b.home.dir, 0o700)
    }
  })

  it('waits for no other Codex on a stub, and stops for one with a login', async () => {
    for (const [login, starts] of [[true, 0], [false, 1]] as const) {
      const b = await bench({ login, more: () => [proc(77, 'codex')] })
      b.runner.begin()
      if (login) {
        expect(await failure(b.exec())).toMatchObject({ name: 'Stop', exit: 6, failure_class: 'other_codex', message: 'Codex still runs · pid 77: pass stopped' })
        expect(b.lines).toEqual(['waiting for Codex · pid 77 · up to 10 min'])
        expect(b.taken()).toBe('')
      } else await b.exec()
      expect(fake.starts()).toHaveLength(starts)
    }
  })

  // pid 46310 stopped a climb pass while other sessions ran the cli's specs: a stand-in for Codex that a spec started, in the
  // system's temp folder, its home a folder there too. It cannot refresh the run's login.
  it('goes on beside a Codex of another login, before the run, while it goes on and at its end, and says so once', async () => {
    const stubAt = join(dir, 'engine-process-Q1', 'codex')
    const stub = proc(46310, 'codex', { path: stubAt, command: `${stubAt} wait`, home: join(dir, 'adapter-test-home-x', '.codex') })
    const b = await bench({ more: () => [stub] })
    b.runner.begin()
    expect(await b.exec()).toMatchObject({ status: 'ok' })
    expect([fake.starts().length, b.taken()]).toEqual([1, 'line\n'])
    expect(b.lines).toEqual([`Codex passed by · pid 46310 · ${stubAt} · its home is ${stub.home}`])
  })

  // The Harness daemon reads usage with a short `codex app-server` in the account's ~/.codex. A login signed in to a home of its
  // own is not refreshed from there.
  it("goes on beside a Codex in the account's ~/.codex, the login in another folder, and says so once", async () => {
    const home = join(account, '.codex')
    mkdirSync(home)
    writeFileSync(join(home, 'auth.json'), LOGIN, { mode: 0o600 })
    const b = await bench({ more: () => [proc(77, 'codex', { path: '/opt/homebrew/bin/codex', command: 'codex app-server', home })] })
    b.runner.begin()
    expect(await b.exec()).toMatchObject({ status: 'ok' })
    expect([fake.starts().length, b.taken()]).toEqual([1, 'line\n'])
    expect(b.lines).toEqual([`Codex passed by · pid 77 · /opt/homebrew/bin/codex · its home is ${home}`])
  })

  // The climb runs on the account's own login, --codex-auth ~/.codex/auth.json, which the Codex app, the daemon's usage read and
  // the person's own sessions share by the person's choice (#5468).
  it.each<[string, string?]>([["the account's ~/.codex, the login in it", '.codex'], ['a folder of its own']])(
    "goes on beside a Codex whose home is the login's own folder, before the run, while it goes on and at its end, and says so once: %s", async (_, at) => {
      if (at !== undefined) {
        auth = join(account, at, 'auth.json')
        mkdirSync(dirname(auth))
        writeFileSync(auth, LOGIN, { mode: 0o600 })
      }
      const home = dirname(auth)
      const b = await bench({ more: () => [proc(77, 'codex', { path: '/opt/homebrew/bin/codex', command: 'codex app-server', home })] })
      b.runner.begin()
      expect(await b.exec()).toMatchObject({ status: 'ok' })
      expect([fake.starts().length, b.taken()]).toEqual([1, 'line\n'])
      expect(b.lines).toEqual([`Codex passed by · pid 77 · /opt/homebrew/bin/codex · its home is the login's folder, ${home}`])
    })

  it.each<[string, (b: Bench) => string | undefined]>([
    ["the account's ~/.codex, its auth.json the link to the login", () => {
      const home = join(account, '.codex')
      if (!existsSync(home)) {
        mkdirSync(home)
        symlinkSync(auth, join(home, 'auth.json'))
      }
      return home
    }],
    ["the eval's home", (b) => b.home.dir],
    ['not known', () => undefined],
    ["another pass's, its auth.json the link to the login", () => {
      const other = join(dir, 'another-pass')
      if (!existsSync(other)) {
        mkdirSync(other)
        symlinkSync(auth, join(other, 'auth.json'))
      }
      return other
    }],
  ])('stops for a Codex whose home is %s, as before', async (_, home) => {
    let b: Bench | undefined
    const other = (): Proc[] => b ? [proc(77, 'codex', { path: '/opt/homebrew/bin/codex', command: 'codex app-server', ...home(b) === undefined ? {} : { home: home(b) } })] : []
    b = await bench({ more: other })
    b.runner.begin()
    expect(await failure(b.exec())).toMatchObject({ name: 'Stop', exit: 6, failure_class: 'other_codex', message: 'Codex still runs · pid 77: pass stopped' })
    expect([fake.starts(), b.lines]).toEqual([[], ['waiting for Codex · pid 77 · up to 10 min']])
  })

  describe('another Codex that comes while the home and the pinned files are looked at', () => {
    /** A bench whose list has it at these looks, the first of all being 1. */
    async function coming(at: (look: number) => boolean, name = 'codex') {
      let look = 0
      const b = await bench({ more: () => at(++look) ? [proc(77, name)] : [] })
      b.runner.begin()
      return b
    }
    const OTHER = { name: 'Stop', exit: 6, failure_class: 'other_codex', message: 'Codex still runs · pid 77: pass stopped' }

    it.each(['codex', 'codex-exec-server'])('is waited for as any other, and nothing starts beside it: %s', async (name) => {
      const b = await coming((look) => look >= 2, name)
      expect(await failure(b.exec())).toMatchObject(OTHER)
      expect([fake.starts(), b.taken(), b.run.held, b.record()]).toEqual([[], '', false, null])
      expect(b.lines).toEqual(['waiting for Codex · pid 77 · up to 10 min'])
    })

    it('is nobody once it has gone: what was looked at is looked at again, and the run starts', async () => {
      const b = await coming((look) => look === 2)
      expect(await b.exec()).toMatchObject({ status: 'ok' })
      expect([fake.starts().length, b.taken()]).toEqual([1, 'line\n'])
    })

    it('what changed meanwhile stops the pass: it is looked at again', async () => {
      let home = ''
      const b = await coming((look) => {
        if (look === 2) writeFileSync(join(home, 'x.db'), '')
        return look === 2
      })
      home = b.home.dir
      expect(await failure(b.exec())).toMatchObject({ name: 'Stop', exit: 6, failure_class: 'foreign_home' })
      expect([fake.starts(), b.taken()]).toEqual([[], ''])
    })

    it('is waited for a bounded number of times, though it comes again each time', async () => {
      let looks = 0
      const b = await coming((look) => {
        looks = look
        // A look with no bound must fail here.
        return look % 2 === 0 && look < 100
      })
      expect(await failure(b.exec())).toMatchObject(OTHER)
      expect([fake.starts(), b.taken(), looks]).toEqual([[], '', 10])
    })

    it('a list that cannot be read then shows nobody alone', async () => {
      const { Refused } = await import('./lib/codex.js')
      const b = await coming((look) => {
        if (look === 2) throw new Refused(6, 'the process list cannot be read')
        return false
      })
      expect(await failure(b.exec())).toMatchObject({ ...OTHER, message: 'the process list cannot be read' })
      expect([fake.starts(), b.taken()]).toEqual([[], ''])
    })
  })

  it("goes on beside a Codex the person told it to pass by, and no other", async () => {
    const server = proc(500, 'codex', { command: 'codex app-server' })
    const others = [server]
    const b = await bench({ more: () => others, ignored: [{ pid: 500, start: START, command: 'codex app-server' }] })
    b.runner.begin()
    expect(await b.exec()).toMatchObject({ status: 'ok' })
    others.push(proc(501, 'codex-exec-server'))
    expect(await failure(b.exec({ turn: 2 }))).toMatchObject({ exit: 6, failure_class: 'other_codex' })
    expect(fake.starts()).toHaveLength(1)
  })

  it('a code-mode host left after a run blocks the next', async () => {
    const b = await bench({ turn: { host: 'stays' } })
    b.runner.begin()
    const first = await failure(b.exec())
    expect(first).toMatchObject(UNSWEPT)
    const host = await gate.at('codex-code-mode-host')
    expect(await failure(b.exec({ turn: 2 }))).toMatchObject({ exit: 6, failure_class: 'other_codex', message: `Codex still runs · pid ${host}: pass stopped` })
    expect(fake.starts()).toHaveLength(1)
    expect(await gate.answers('codex-code-mode-host')).toBe(true)
    expect([seen.swept, sent()], 'nothing that stays is ended, and no check may run beside it').toEqual([[], []])
    gate.open('codex-code-mode-host')
    gone(host)
    fake.plan({ turns: {} })
    expect(await b.exec({ turn: 2, thread: (first.cause as CodexRun).thread! })).toMatchObject({ status: 'ok' })
  })

  it.each<[string, (b: Bench) => void]>([
    ['a file', (b) => { unlinkSync(link(b)); writeFileSync(link(b), '{}\n') }],
    ['gone', (b) => unlinkSync(link(b))],
  ])('starts nothing when the link to the login is %s, and leaves it', async (_, change) => {
    const b = await bench()
    b.runner.begin()
    change(b)
    const before = tree(b.home.dir)
    expect(await failure(b.exec())).toMatchObject({ exit: 6, failure_class: 'link_replaced' })
    expect([fake.starts(), b.taken(), tree(b.home.dir)]).toEqual([[], '', before])
  })

  it.each<[string, (at: string) => void]>([
    ['a link to a login', (at) => symlinkSync(auth, at)], ['a link to nothing', (at) => symlinkSync('/nowhere', at)], ['a file', (at) => writeFileSync(at, LOGIN)], ['a folder', (at) => mkdirSync(at)],
  ])("starts nothing in a stub's home that has come to hold %s: a run there is ended by signals", async (_, put) => {
    const b = await bench({ login: false })
    b.runner.begin()
    await b.exec()
    put(link(b))
    const before = tree(b.home.dir)
    const LOGINS = { name: 'Stop', exit: 6, failure_class: 'link_replaced', message: "a stub's home holds no auth.json" }
    expect(await failure(b.exec({ turn: 2 }))).toMatchObject(LOGINS)
    expect([fake.starts().length, b.taken()]).toEqual([1, 'line\n'])
    expect(await failure(() => b.runner.end())).toMatchObject(LOGINS)
    expect([tree(b.home.dir), sent().filter(([, signal]) => signal !== 'SIGKILL')]).toEqual([before, []])
  })

  it("a login that comes into a stub's home while a run goes on is told at its end", async () => {
    const b = await bench({ login: false, turn: { plants: [{ in: 'home', path: 'auth.json' }] } })
    b.runner.begin()
    expect(await failure(b.exec())).toMatchObject({ name: 'Stop', exit: 6, failure_class: 'link_replaced', message: "a stub's home holds no auth.json", cause: { status: 'ok' } })
    expect(existsSync(link(b))).toBe(true)
  })

  it.each<[string, () => void, string]>([
    ['is closed to writing', () => chmodSync(auth, 0o400), 'the login cannot be written'],
    ['is in a folder closed to writing', () => chmodSync(dirname(auth), 0o500), "the login's folder cannot be written"],
    ['has a folder at its lock', () => { unlinkSync(`${auth}.lock`); mkdirSync(`${auth}.lock`) }, "the login's lock is not its own"],
  ])('starts nothing with a login that no Codex could save, as it %s by now: its link is taken all the same', async (_, change, message) => {
    const b = await bench()
    b.runner.begin()
    change()
    expect(await failure(b.exec())).toMatchObject({ name: 'Stop', exit: 6, failure_class: 'home_changed', message })
    expect([fake.starts(), b.taken()]).toEqual([[], ''])
    b.runner.end()
    expect([existsSync(link(b)), b.owner()]).toEqual([false, null])
  })

  it('starts nothing, and writes no mark, in a home that is at its path by a link since it was looked at', async () => {
    const [b, other] = [await bench(), await bench({ login: false })]
    b.runner.begin()
    const before = tree(other.home.dir)
    const take = (): void => {
      renameSync(b.home.dir, join(dir, 'moved'))
      symlinkSync(other.home.dir, b.home.dir)
    }
    expect(await failure(b.exec({ take }))).toMatchObject({ name: 'Stop', exit: 6, failure_class: 'home_changed' })
    expect([fake.starts(), tree(other.home.dir)]).toEqual([[], before])
    expect(other.reopen(null)).toEqual(other.home)
  })

  it('a home that was retired by what looked between two runs starts nothing, and its end tells nothing of its link', async () => {
    const b = await bench()
    b.runner.begin()
    await b.exec()
    const { retire } = await import('./lib/codexHome.js')
    expect(retire(b.home)).toBe(true)
    const before = tree(b.home.dir)
    expect(await failure(b.exec({ turn: 2 }))).toMatchObject({ name: 'Stop', exit: 6, failure_class: 'foreign_home', message: 'the home is retired' })
    b.runner.end()
    expect([tree(b.home.dir), fake.starts().length, b.taken()]).toEqual([before, 1, 'line\n'])
  })

  it('starts nothing that its mark cannot say', async () => {
    const b = await bench()
    b.runner.begin()
    const take = (): void => chmodSync(b.home.dir, 0o500)
    expect(await failure(b.exec({ take }))).toMatchObject({ name: 'Stop', exit: 6, failure_class: 'home_changed', message: 'the mark in the home cannot be written' })
    chmodSync(b.home.dir, 0o700)
    expect([fake.starts(), b.run.held, b.runner.interrupted()]).toEqual([[], false, null])
  })

  it('takes back its word when Codex does not start', async () => {
    const b = await bench()
    b.runner.begin()
    chmodSync(b.run.place.cwd, 0o000)
    try {
      await expect(b.exec()).rejects.toThrow('codex did not start')
    } finally {
      chmodSync(b.run.place.cwd, 0o700)
    }
    expect([b.run.held, b.record(), b.runner.interrupted(), b.runner.left()]).toEqual([false, null, null, null])
    rmSync(join(b.root, 'turn-1.jsonl'))
    rmSync(join(b.root, 'turn-1.err'))
    expect(await b.exec()).toMatchObject({ status: 'ok' })
  })

  it.each(SIDES)("the door's no before a start is a stop by its own exit, with %s", async (_, login) => {
    const b = await bench({ login })
    b.runner.begin()
    b.run.place.home = account
    expect(await failure(b.exec())).toMatchObject({ name: 'Stop', exit: 2, failure_class: 'error' })
    expect([fake.starts(), b.run.held]).toEqual([[], false])
    if (login) expect(b.record()).toBeNull()
  })

  it('a home that becomes foreign between its look and the start is retired by the door\'s own no', async () => {
    const b = await bench()
    b.runner.begin()
    const take = (): void => writeFileSync(join(b.home.dir, 'x.db'), '')
    expect(await failure(b.exec({ take }))).toMatchObject({ exit: 6, failure_class: 'foreign_home' })
    expect([fake.starts(), b.run.held]).toEqual([[], false])
    expect(() => b.reopen(auth)).toThrow('not its own')
  })
})

describe('while a run with a login goes on', () => {
  it('the mark says so before it is started, names it while it runs, and no more after', async () => {
    const b = await bench({ turn: { hang: true } })
    const mark = (): Running | null => JSON.parse(readFileSync(join(b.home.dir, '.home-mark'), 'utf8')).running as Running | null
    fake.plan({ copies: [join(b.home.dir, '.home-mark')], turns: { '*': { hang: true } } })
    b.runner.begin()
    const atStart: [Running | null, boolean][] = []
    seen.atStart = () => atStart.push([mark(), b.run.held])
    const run = b.exec()
    const pid = await gate.at('codex')
    expect(atStart).toEqual([[{ pid: process.pid, start: '', root: b.root }, true]])
    expect(JSON.parse(copies(0)).running).toMatchObject({ root: b.root })
    expect(mark()).toEqual({ pid, start: psOf(pid)!.start, root: b.root })
    expect(b.run.held).toBe(true)
    gate.open('codex')
    expect(await run).toMatchObject({ status: 'ok' })
    expect([mark(), b.run.held]).toEqual([null, false])
    expect(fake.said('signals')).toBe('')
  })

  it('a mark that cannot be written leaves no run untold of: the pass stops at its end', async () => {
    const b = await bench({ turn: { hang: true } })
    b.runner.begin()
    seen.atStart = () => chmodSync(b.home.dir, 0o500)
    // The fake cannot make its installation id there: one is.
    writeFileSync(join(b.home.dir, 'installation_id'), 'x')
    const stop = failure(b.exec())
    const pid = await gate.at('codex')
    expect(b.record()).toEqual({ pid: process.pid, start: '', root: b.root })
    expect([b.run.held, b.runner.interrupted()?.pid]).toEqual([true, pid])
    gate.open('codex')
    expect(await stop).toMatchObject({ exit: 6, failure_class: 'home_changed' })
    expect([fake.said('signals'), ended()]).toEqual(['', ['codex']])
    chmodSync(b.home.dir, 0o700)
  })

  const others: Proc[] = []
  beforeEach(() => {
    others.length = 0
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  })

  it('another Codex that appears stops the pass at the run\'s own end, though it is gone by then', async () => {
    const b = await bench({ turn: { hang: true }, more: () => others })
    b.runner.begin()
    const stop = failure(b.exec())
    const pid = await gate.at('codex')
    vi.advanceTimersByTime(60_000)
    expect(b.lines).toEqual([])
    others.push(proc(77, 'codex', { command: 'codex exec' }))
    vi.advanceTimersByTime(4_000)
    expect(b.lines).toEqual(['Codex started beside the run · pid 77 · codex · parent 1'])
    expect([b.run.held, b.record()?.pid, await gate.answers('codex')]).toEqual([true, pid, true])
    others.length = 0
    vi.advanceTimersByTime(4_000)
    gate.open('codex')
    expect(await stop).toMatchObject({ name: 'Stop', exit: 6, failure_class: 'other_codex', cause: { status: 'ok' } })
    expect([ended(), fake.said('signals'), sent(), b.record()]).toEqual([['codex'], '', [], null])
  })

  it.each(['codex', 'codex-exec-server', 'codex-code-mode-host'])('a %s of nobody it knows is another Codex', async (name) => {
    const b = await bench({ turn: { hang: true }, more: () => others })
    b.runner.begin()
    const stop = failure(b.exec())
    await gate.at('codex')
    others.push(proc(78, name))
    vi.advanceTimersByTime(2_000)
    others.length = 0
    gate.open('codex')
    expect(await stop).toMatchObject({ exit: 6, failure_class: 'other_codex' })
  })

  it('is asked as it starts, and once more at its end', async () => {
    let began = false
    seen.atStart = () => { began = true }
    for (const there of [() => began && ended().length === 0, () => ended().length > 0]) {
      rmSync(join(fake.log, 'ended'), { force: true })
      began = false
      const b = await bench({ more: () => there() ? [proc(79, 'codex')] : [] })
      b.runner.begin()
      expect(await failure(b.exec())).toMatchObject({ exit: 6, failure_class: 'other_codex' })
    }
  })

  it('a list that cannot be read shows nobody alone', async () => {
    let broken = false
    const b = await bench({ turn: { hang: true }, more: () => { if (broken) throw new Error('the process list cannot be read'); return [] } })
    b.runner.begin()
    const stop = failure(b.exec())
    await gate.at('codex')
    broken = true
    vi.advanceTimersByTime(2_000)
    broken = false
    expect(b.lines).toEqual(['The process list cannot be read.'])
    gate.open('codex')
    expect(await stop).toMatchObject({ exit: 6, failure_class: 'other_codex' })
    expect([ended(), fake.said('signals')]).toEqual([['codex'], ''])
  })

  it("its own code-mode host and commands, and an ignored app-server, are no other Codex: then, and at its end", async () => {
    const ignored = [{ pid: 500, start: START, command: 'codex app-server' }]
    const b = await bench({ turn: { hang: true, host: 'stays', commands: ['zsh'] }, more: () => [proc(500, 'codex', { command: 'codex app-server' })], ignored })
    b.runner.begin()
    const run = b.exec()
    await gate.at('codex')
    expect(b.table().map(({ name }) => name).sort()).toEqual(['codex', 'codex', 'codex-code-mode-host', 'zsh'])
    vi.advanceTimersByTime(20_000)
    gate.open('codex')
    // It stays, so the run is unswept: it is none that stops the pass.
    expect(await failure(run)).toMatchObject(UNSWEPT)
    expect(b.lines).toEqual([])
  })

  it('a codex it started for a patch is no other Codex, and is one once no parent leads to the run', async () => {
    const b = await bench({ turn: { hang: true }, more: () => others })
    b.runner.begin()
    const stop = failure(b.exec())
    const pid = await gate.at('codex')
    others.push(proc(81, 'codex', { ppid: 82 }), proc(82, 'sandbox-exec', { ppid: 83 }), proc(83, 'zsh', { ppid: pid }))
    vi.advanceTimersByTime(20_000)
    expect(b.lines).toEqual([])
    others.pop()
    vi.advanceTimersByTime(2_000)
    expect(b.lines).toEqual(['Codex started beside the run · pid 81 · codex · parent 82 sandbox-exec'])
    others.length = 0
    gate.open('codex')
    expect(await stop).toMatchObject({ exit: 6, failure_class: 'other_codex' })
  })

  it('is asked no more once it has ended, and its time is no more counted', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] })
    const b = await bench()
    b.runner.begin()
    await b.exec({ timeoutMs: 1_260_000 })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a list that cannot be read at its end ends nothing in its root, and stops the pass', async () => {
    const b = await bench({ turn: { commands: ['zsh'] }, more: () => { if (ended().length > 0) throw new Error('the process list cannot be read'); return [] } })
    b.runner.begin()
    expect(await failure(b.exec())).toMatchObject({ exit: 6, failure_class: 'other_codex' })
    expect([seen.swept, await gate.answers('zsh'), b.lines]).toEqual([[], true, ['The process list cannot be read.', STAYS]])
  })
})

// A person's Codex stays open on the eval's Mac beside the passes (#6075): one that is idle uses none of the login's limits.
describe('an open Codex beside a run with a login', () => {
  /** The person's Codex, as ps has it, with the CPU time its processes have taken. */
  const open = (cpu: number): Proc => proc(77, 'codex', { path: '/opt/homebrew/bin/codex', command: '/opt/homebrew/bin/codex --no-daemon', cpu })
  const IDLE = 'Codex passed by · pid 77 · /opt/homebrew/bin/codex · open and idle'
  const BUSY = 'Codex at work beside the run · pid 77 · /opt/homebrew/bin/codex · parent 1'
  beforeEach(() => {
    // The wait sleeps on these, the looks of a run go off on them, and an open Codex is looked at for WORK_LOOK_MS of them.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'] })
  })

  it('lets the pass run once it was looked at idle for 10 s, says so once, and is no other Codex during the run nor at its end', async () => {
    const b = await bench({ turn: { hang: true, commands: ['zsh'] }, more: () => [open(5_000)], waitMs: OTHERS_WAIT_MS })
    b.runner.begin()
    const run = b.exec()
    await vi.advanceTimersByTimeAsync(WORK_LOOK_MS)
    expect(b.lines).toEqual([IDLE])
    await gate.at('codex')
    vi.advanceTimersByTime(60_000)
    gate.open('codex')
    expect(await run).toMatchObject({ status: 'ok' })
    // Its sweep goes on beside it: it was there before the run, and idle at its end.
    expect([fake.starts().length, b.taken(), b.lines, seen.swept]).toEqual([1, 'line\n', [IDLE], [b.root]])
  })

  it('the next run goes on at once beside it: what the run before looked at counts, and it is not told again', async () => {
    const b = await bench({ more: () => [open(5_000)], waitMs: OTHERS_WAIT_MS })
    b.runner.begin()
    const first = b.exec()
    await vi.advanceTimersByTimeAsync(WORK_LOOK_MS)
    expect(b.lines).toEqual([IDLE])
    const { thread } = await first
    vi.advanceTimersByTime(2_000)
    const looks = fake.said('looks').length
    expect(await b.exec({ turn: 2, prompt: 'And now?', thread })).toMatchObject({ status: 'ok' })
    expect([fake.starts().length, b.lines]).toEqual([2, [IDLE]])
    expect(fake.said('looks').length - looks).toBeLessThanOrEqual(4)
  })

  it('waits for one at work as long as it may, says so once, and stops the pass: nothing starts', async () => {
    let cpu = 5_000
    const b = await bench({ more: () => [open(cpu += 1_000)], waitMs: OTHERS_WAIT_MS })
    b.runner.begin()
    const stop = failure(b.exec())
    await vi.advanceTimersByTimeAsync(OTHERS_WAIT_MS)
    expect(await stop).toMatchObject({ name: 'Stop', exit: 6, failure_class: 'other_codex', message: 'Codex still runs · pid 77: pass stopped' })
    expect([fake.starts(), b.taken(), b.lines]).toEqual([[], '', ['waiting for Codex · pid 77 · up to 10 min']])
  })

  it('goes on once one at work is idle for 10 s', async () => {
    let cpu = 5_000
    let looks = 0
    const b = await bench({ more: () => [open(++looks < 10 ? cpu += 1_000 : cpu)], waitMs: OTHERS_WAIT_MS })
    b.runner.begin()
    const run = b.exec()
    await vi.advanceTimersByTimeAsync(18 * 1_000 + WORK_LOOK_MS)
    expect(b.lines).toEqual(['waiting for Codex · pid 77 · up to 10 min', IDLE])
    expect(await run).toMatchObject({ status: 'ok' })
  })

  it('stops the pass at the end of a run beside which it went to work, as another Codex does, and tells it', async () => {
    let cpu = 5_000
    const b = await bench({ turn: { hang: true }, more: () => [open(cpu)], waitMs: OTHERS_WAIT_MS })
    b.runner.begin()
    const stop = failure(b.exec())
    await vi.advanceTimersByTimeAsync(WORK_LOOK_MS)
    expect(b.lines).toEqual([IDLE])
    await gate.at('codex')
    vi.advanceTimersByTime(60_000)
    expect(b.lines).toEqual([IDLE])
    cpu += 2_000
    vi.advanceTimersByTime(2_000)
    expect(b.lines).toEqual([IDLE, BUSY])
    cpu += 2_000
    vi.advanceTimersByTime(4_000)
    expect(b.lines, 'once').toEqual([IDLE, BUSY])
    gate.open('codex')
    expect(await stop).toMatchObject({ name: 'Stop', exit: 6, failure_class: 'other_codex', cause: { status: 'ok' } })
  })

  it('so does one that went to work as the run ended: its end looks too, and nothing in its root is ended beside it', async () => {
    let cpu = 5_000
    const b = await bench({ turn: { commands: ['zsh'] }, more: () => [open(ended().length > 0 ? cpu += 2_000 : cpu)], waitMs: OTHERS_WAIT_MS })
    b.runner.begin()
    const stop = failure(b.exec())
    await vi.advanceTimersByTimeAsync(WORK_LOOK_MS)
    expect(b.lines).toEqual([IDLE])
    expect(await stop).toMatchObject({ exit: 6, failure_class: 'other_codex' })
    expect([b.lines, seen.swept, await gate.answers('zsh')]).toEqual([[IDLE, BUSY, STAYS], [], true])
  })

  it('one that came during the run is another Codex, though it is idle', async () => {
    const others: Proc[] = []
    const b = await bench({ turn: { hang: true }, more: () => others, waitMs: OTHERS_WAIT_MS })
    b.runner.begin()
    const stop = failure(b.exec())
    await gate.at('codex')
    others.push(open(5_000))
    vi.advanceTimersByTime(20_000)
    expect(b.lines).toEqual(['Codex started beside the run · pid 77 · /opt/homebrew/bin/codex · parent 1'])
    gate.open('codex')
    expect(await stop).toMatchObject({ exit: 6, failure_class: 'other_codex' })
  })
})

describe("Orca's own Codex beside a run with a login", () => {
  const app = proc(50, 'Orca', { orca: true })
  const SECRET = '/Users/person/codex login --token secret'
  const LATER = 'Sat Nov 28 10:00:01 2026'
  const codex = (pid: number, more: Partial<Proc> = {}): Proc => proc(pid, 'codex', { ppid: 50, command: SECRET, ...more })
  const AT = Date.UTC(2026, 10, 30, 10)
  /** So many seconds after the test's clock began, as a row has it. */
  const at = (s: number): string => new Date(AT + s * 1000).toISOString()
  /** What is said of one that was there at these two looks alone, or from one to the other. */
  const one = (pid: number, first: number, last = first) => ({ pid, first: at(first), last: at(last) })

  /** What is on the list beside the run. */
  let others: Proc[]
  beforeEach(() => {
    others = [app]
    // The looks, and when they are, are the test's: none is earlier or later on a busy Mac.
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'], now: AT })
  })

  /** A run that waits at the gate, with Orca on the list. */
  async function hung(turn: FakeTurn = {}, ignored: Ignored[] = []) {
    const b = await bench({ turn: { ...turn, hang: true }, more: () => others, ignored })
    b.runner.begin()
    const going = b.exec()
    // Each test asks how it ended: until then nobody does.
    going.catch(() => {})
    await gate.at('codex')
    const look = (...list: Proc[]): void => {
      others = list
      vi.advanceTimersByTime(2_000)
    }
    const end = (): Promise<CodexRun> => {
      gate.open('codex')
      return going
    }
    return { ...b, look, end }
  }

  /** What a run that went on, or the run a stop has, says was beside it. */
  const besideOf = (run: unknown): unknown => (run as { beside?: unknown }).beside

  it('is written down, and the pass goes on', async () => {
    const b = await hung()
    b.look(app)
    b.look(app, codex(77))
    b.look(app, codex(77))
    b.look(codex(78), codex(77), app)
    b.look(app)
    const run = await b.end()
    expect(run).toMatchObject({ status: 'ok' })
    expect((besideOf(run) as { seen: { pid: number }[] }).seen.sort((x, y) => x.pid - y.pid)).toEqual([one(77, 4, 8), one(78, 8)])
    expect([b.lines, b.record(), b.run.held, sent(), fake.said('signals'), seen.swept]).toEqual([[], null, false, [], '', [b.root]])
    // Another run has its own, and none was seen beside this one.
    fake.plan({ turns: { '*': {} } })
    expect(await b.exec({ run: another(b, 'second') })).not.toHaveProperty('beside')
  })

  it('has no path, no command line and nothing but its pid and the two times in the result', async () => {
    const b = await hung()
    b.look(app, codex(77))
    b.look(app)
    const run = await b.end()
    expect(besideOf(run)).toEqual({ seen: [one(77, 2)], more: 0 })
    expect(JSON.stringify(run)).not.toMatch(/secret|Users.person|Orca/)
  })

  it('is seen as the run starts, and once more at its end', async () => {
    let [began, waited] = [false, false]
    // Its pid is made up, and may be one of this Mac's: none is waited for.
    seen.impatient = true
    Object.assign(seen, { atStart: () => { began = true }, onWait: () => { waited = true } })
    for (const there of [() => began && ended().length === 0, () => ended().length > 0 && !waited]) {
      rmSync(join(fake.log, 'ended'), { force: true })
      began = false
      seen.swept.length = 0
      const b = await bench({ more: () => there() ? [app, codex(79)] : [app] })
      b.runner.begin()
      const run = await b.exec()
      expect(run).toMatchObject({ status: 'ok' })
      expect([besideOf(run), seen.swept, b.lines]).toEqual([{ seen: [one(79, 0)], more: 0 }, [b.root], []])
    }
    expect(waited).toBe(true)
  })

  it('is waited for before an exec, as any other', async () => {
    others = [app, codex(77)]
    const b = await bench({ more: () => others })
    b.runner.begin()
    expect(await failure(b.exec())).toMatchObject({ name: 'Stop', exit: 6, failure_class: 'other_codex', message: 'Codex still runs · pid 77: pass stopped' })
    expect([fake.starts(), b.taken(), b.lines]).toEqual([[], '', ['waiting for Codex · pid 77 · up to 10 min']])
  })

  it('is waited for before the next exec, when it outlives the run it was seen beside', async () => {
    seen.impatient = true
    const b = await hung()
    b.look(app, codex(77))
    expect(besideOf((await failure(b.end())).cause)).toEqual({ seen: [one(77, 2)], more: 0 })
    expect(await failure(b.exec({ run: another(b, 'second') }))).toMatchObject({ exit: 6, failure_class: 'other_codex' })
    expect(fake.starts()).toHaveLength(1)
  })

  it('is as any other where a pass begins after a run whose start was never read', async () => {
    others = [app, codex(77)]
    const b = await bench({ more: () => others })
    b.setRecord({ pid: 4_000_000, start: '', root: b.root })
    expect(() => b.runner.begin()).toThrow(expect.objectContaining({ exit: 6, message: 'Codex still runs · pid 77' }))
  })

  describe('at the end of a run that left a command at work', () => {
    let waited: number[]
    beforeEach(() => { waited = [] })

    /** A process of the test's, at the gate by this name, that the list has as another codex* of Orca's. */
    async function orcas(name: string, more: Partial<Proc> = {}): Promise<Proc> {
      const child = spawn(fake.file, ['beside', name, 'stays'], { cwd: dir, stdio: ['pipe', 'pipe', 'ignore'] })
      return codex(await gate.at(name), { ...more, pid: child.pid! })
    }
    /** What becomes of the list, and of who is waited for, at each wait in turn. */
    function waits(...turns: (() => void)[]): void {
      seen.onWait = (pid) => {
        waited.push(pid)
        turns[waited.length - 1]?.()
      }
    }
    const left = { commands: ['zsh'] }
    /** Nothing was signalled, and the command the run left goes on: the test ends it, by its own pid. */
    async function untouched(command: number): Promise<void> {
      expect([await gate.answers('zsh'), sent(), fake.said('signals'), seen.swept]).toEqual([true, [], '', []])
      process.kill(command, 'SIGKILL')
      gone(command)
    }

    it('is waited for, and then what the run left is ended', async () => {
      const b = await hung(left)
      const command = await gate.at('zsh')
      const a = await orcas('a')
      others = [app, a]
      waits(() => { others = [app]; gate.open('a') })
      const run = await b.end()
      expect(run).toMatchObject({ status: 'ok', beside: { seen: [one(a.pid, 0)], more: 0 } })
      expect([waited, seen.swept, fake.said('signals').includes('a SIG'), b.lines]).toEqual([[a.pid], [b.root], false, []])
      gone(command)
    })

    it('is not signalled, and nothing is, when it stays past the bound: the run is unswept', async () => {
      seen.impatient = true
      const b = await hung(left)
      const command = await gate.at('zsh')
      const a = await orcas('a')
      others = [app, a]
      waits()
      const stop = await failure(b.end())
      expect(stop).toMatchObject({ ...UNSWEPT, cause: { status: 'ok', beside: { seen: [one(a.pid, 0)], more: 0 } } })
      // Once: no bound is given to it again.
      expect([waited, await gate.answers('a')]).toEqual([[a.pid], true])
      await untouched(command)
    })

    it('is waited for when it has the pid of one that was waited for past the bound', async () => {
      seen.impatient = true
      const b = await hung(left)
      const command = await gate.at('zsh')
      const a = await orcas('a')
      others = [app, a]
      waits(() => { others = [app, { ...a, start: LATER }] })
      expect(await failure(b.end())).toMatchObject(UNSWEPT)
      expect(waited).toEqual([a.pid, a.pid])
      await untouched(command)
    })

    it('is waited for as a host of its own name is', async () => {
      seen.impatient = true
      const b = await hung(left)
      const command = await gate.at('zsh')
      const a = await orcas('a', { name: 'codex-code-mode-host' })
      others = [app, a]
      waits()
      expect(await failure(b.end())).toMatchObject(UNSWEPT)
      expect(waited).toEqual([a.pid])
      await untouched(command)
    })

    it('is waited for when it comes during the wait for another, which went', async () => {
      const b = await hung(left)
      const command = await gate.at('zsh')
      const [a, c] = [await orcas('a'), await orcas('c')]
      others = [app, a]
      waits(() => { others = [c, app]; gate.open('a') }, () => { others = [app]; gate.open('c') })
      const run = await b.end()
      expect(run).toMatchObject({ status: 'ok', beside: { seen: [one(a.pid, 0), one(c.pid, 0)], more: 0 } })
      expect([waited, seen.swept, b.lines]).toEqual([[a.pid, c.pid], [b.root], []])
      gone(command)
    })

    it('is waited for to its own end, though the wait for another was over before', async () => {
      const b = await hung(left)
      const command = await gate.at('zsh')
      const [a, c] = [await orcas('a'), await orcas('c')]
      others = [app, a, c]
      const both = new Promise<void>((done) => {
        waits(() => { seen.impatient = true }, () => { seen.impatient = false; done() })
      })
      const run = b.end()
      await both
      // What goes on when the first wait is over does so before the next turn of the loop.
      await new Promise((done) => setImmediate(done))
      expect([waited, seen.swept]).toEqual([[a.pid, c.pid], []])
      others = [app]
      gate.open('c')
      expect(await run).toMatchObject({ status: 'ok' })
      expect([waited, seen.swept]).toEqual([[a.pid, c.pid], [b.root]])
      gone(command)
    })

    it('is looked for again when the list still has it right after its end', async () => {
      const b = await hung(left)
      const command = await gate.at('zsh')
      const a = await orcas('a')
      others = [app, a]
      waits(() => gate.open('a'), () => { others = [app] })
      expect(await b.end()).toMatchObject({ status: 'ok' })
      expect([waited, seen.swept]).toEqual([[a.pid, a.pid], [b.root]])
      gone(command)
    })

    it('is waited for beside the host of the run, and both are looked for once they went', async () => {
      const b = await hung({ ...left, host: 'slow' })
      const command = await gate.at('zsh')
      const a = await orcas('a')
      others = [app, a]
      const dropped = gate.at('codex-code-mode-host dropped')
      waits(() => {
        others = [app]
        gate.open('a')
        // It may be a moment before it says that its pipe is dropped.
        void dropped.then(() => gate.open('codex-code-mode-host dropped'))
      })
      expect(await b.end()).toMatchObject({ status: 'ok' })
      expect([[...waited].sort(), seen.swept]).toEqual([[a.pid, await dropped].sort(), [b.root]])
      gone(command)
    })

    it('leaves the pass to what stops it when a stranger comes during the wait: that one is waited for by nobody', async () => {
      const b = await hung(left)
      const command = await gate.at('zsh')
      const a = await orcas('a')
      others = [app, a]
      waits(() => { others = [app, codex(78, { ppid: 1 })]; gate.open('a') })
      expect(await failure(b.end())).toMatchObject({ name: 'Stop', exit: 6, failure_class: 'other_codex', cause: { beside: { seen: [one(a.pid, 0)] } } })
      expect([waited, b.lines]).toEqual([[a.pid], ['Codex started beside the run · pid 78 · codex · parent 1', STAYS]])
      await untouched(command)
    })

    it.each(['before', 'after'])('is not all that blocks when a stranger is listed %s it: the pass stops as it did', async (where) => {
      seen.impatient = true
      const b = await hung(left)
      const command = await gate.at('zsh')
      const [a, stranger] = [await orcas('a'), codex(78, { ppid: 1 })]
      others = where === 'before' ? [app, stranger, a] : [app, a, stranger]
      waits()
      expect(await failure(b.end())).toMatchObject({ name: 'Stop', exit: 6, failure_class: 'other_codex' })
      expect(waited).toEqual([a.pid])
      await untouched(command)
    })

    it.each(['before', 'after'])('is not all that stays when a host does too, listed %s it: the run is unswept', async (where) => {
      seen.impatient = true
      const b = await hung(left)
      const command = await gate.at('zsh')
      const [a, host] = [await orcas('a'), codex(78, { ppid: 1, name: 'codex-code-mode-host' })]
      others = where === 'before' ? [app, host, a] : [app, a, host]
      waits()
      expect(await failure(b.end())).toMatchObject(UNSWEPT)
      expect([...waited].sort()).toEqual([a.pid, 78].sort())
      await untouched(command)
    })

    it('a host that comes after the first look is waited for by nobody, as it was, and the run is unswept', async () => {
      const b = await hung(left)
      const command = await gate.at('zsh')
      const a = await orcas('a')
      others = [app, a]
      waits(() => { others = [app, codex(78, { ppid: 1, name: 'codex-code-mode-host' })]; gate.open('a') })
      expect(await failure(b.end())).toMatchObject(UNSWEPT)
      expect(waited).toEqual([a.pid])
      await untouched(command)
    })

    it('a list that cannot be read after the wait ends nothing, and stops the pass', async () => {
      const b = await hung(left)
      const command = await gate.at('zsh')
      const a = await orcas('a')
      others = [app, a]
      waits(() => { others = new Proxy([], { get: () => { throw new Error('the process list cannot be read') } }); gate.open('a') })
      expect(await failure(b.end())).toMatchObject({ exit: 6, failure_class: 'other_codex' })
      expect([waited, b.lines]).toEqual([[a.pid], ['The process list cannot be read.', STAYS]])
      others = [app]
      await untouched(command)
    })

    it('is waited for five times and no more, though another comes each time', async () => {
      // Their pids are made up, and may be some of this Mac's: none is waited for.
      seen.impatient = true
      const b = await hung(left)
      const command = await gate.at('zsh')
      let next = 200
      others = [app, codex(next)]
      seen.onWait = (pid) => {
        waited.push(pid)
        // A wait with no bound must fail here.
        if (waited.length > 20) others = [app]
        else others = [app, codex(++next)]
      }
      expect(await failure(b.end())).toMatchObject({ ...UNSWEPT, cause: { status: 'ok', beside: { seen: Array.from({ length: 6 }, (_, i) => one(200 + i, 0)) } } })
      expect(waited).toEqual([200, 201, 202, 203, 204])
      await untouched(command)
    })

    it('is told after what the pass must stop for', async () => {
      seen.impatient = true
      const b = await hung({ ...left, limit: true })
      const command = await gate.at('zsh')
      const a = await orcas('a')
      others = [app, a]
      expect(await failure(b.end())).toMatchObject({ exit: 3, failure_class: 'account_limited', cause: { beside: { seen: [one(a.pid, 0)] } } })
      expect(b.lines).toEqual([STAYS])
      await untouched(command)
    })
  })

  it.each<[string, Proc[], string]>([
    ['a shell under Orca', [app, proc(60, 'zsh', { ppid: 50 }), codex(77, { ppid: 60 })], 'parent 60 zsh'],
    ['another app named Orca', [app, proc(60, 'Orca'), codex(77, { ppid: 60 })], 'parent 60 Orca'],
    ['an Orca whose line is gone', [codex(77)], 'parent 50'],
    ['a pid that is now another process', [proc(50, 'zsh', { start: LATER }), codex(77)], 'parent 50 zsh'],
    ['a pid that is now Orca', [{ ...app, start: LATER }, codex(77)], 'parent 50 Orca'],
    ["Orca's codex", [app, codex(76), codex(77, { ppid: 76 })], 'parent 76 codex'],
    ["Orca's codex, listed after it", [codex(77, { ppid: 76 }), codex(76), app], 'parent 76 codex'],
    ["a shell of Orca's codex", [app, codex(76), proc(60, 'zsh', { ppid: 76 }), codex(77, { ppid: 60 })], 'parent 60 zsh'],
    ['launchd', [app, codex(77, { ppid: 1 })], 'parent 1'],
  ])('is none whose parent is %s: the pass stops after the run', async (_, list, parent) => {
    const b = await hung()
    b.look(...list)
    expect(b.lines).toEqual([`Codex started beside the run · pid 77 · codex · ${parent}`])
    expect(await gate.answers('codex'), 'not before').toBe(true)
    b.look(app)
    const stop = await failure(b.end())
    expect(stop).toMatchObject({ name: 'Stop', exit: 6, failure_class: 'other_codex', cause: { status: 'ok' } })
    const orcas = list.some(({ pid }) => pid === 76) ? { seen: [one(76, 2)], more: 0 } : undefined
    expect([besideOf(stop.cause), fake.said('signals'), sent(), b.record()]).toEqual([orcas, '', [], null])
  })

  it.each<[string, Proc[]]>([
    ['launchd took it as Orca ended', [codex(77, { ppid: 1 })]],
    ['its pid is used again under a shell', [app, proc(60, 'zsh', { ppid: 50 }), codex(77, { ppid: 60, start: LATER })]],
  ])('is none from the look where %s, whatever it was before', async (_, list) => {
    const b = await hung()
    b.look(app, codex(77))
    expect(b.lines).toEqual([])
    b.look(...list)
    b.look(app)
    const { failure_class, cause } = await failure(b.end())
    expect([failure_class, besideOf(cause)]).toEqual(['other_codex', { seen: [one(77, 2)], more: 0 }])
  })

  it('is one more when Orca starts another that has the pid again', async () => {
    const b = await hung()
    b.look(app, codex(77))
    b.look(app, codex(77, { start: LATER }))
    b.look(app)
    expect(besideOf(await b.end())).toEqual({ seen: [one(77, 2), one(77, 4)], more: 0 })
  })

  it('is none that the person named to be passed by, once it is in use', async () => {
    const b = await hung({}, [{ pid: 77, start: START, command: SECRET }])
    b.look(app, codex(77))
    expect(b.lines).toEqual([])
    b.look(app, codex(77), proc(60, 'zsh', { ppid: 77 }))
    b.look(app)
    const { failure_class, cause } = await failure(b.end())
    expect([failure_class, besideOf(cause)]).toEqual(['other_codex', undefined])
  })

  it('21 of them give 20 and one more', async () => {
    const b = await hung()
    for (let i = 0; i < 21; i++) b.look(app, codex(200 + i))
    b.look(app)
    expect(besideOf(await b.end())).toEqual({ seen: Array.from({ length: 20 }, (_, i) => one(200 + i, 2 * i + 2)), more: 1 })
  })

  it('counts each past the 20th once, however long it is there, and goes on telling when the 20 were last seen', async () => {
    const b = await hung()
    const all = Array.from({ length: 23 }, (_, i) => codex(200 + i))
    const looks = [all.slice(0, 20), all.slice(0, 21), all.slice(0, 21), all.slice(19, 21), all.slice(19), [...all.slice(19), codex(220, { start: LATER })], []]
    const more = looks.map((list) => {
      b.look(app, ...list)
      return b.runner.interrupted()!.beside!.more
    })
    expect(more).toEqual([0, 1, 1, 1, 3, 4, 4])
    expect(besideOf(await b.end())).toEqual({ seen: all.slice(0, 20).map(({ pid }, i) => one(pid, 2, i === 19 ? 12 : 6)), more: 4 })
  })

  it.each<[string, FakeTurn, string]>([
    ['an account limit', { limit: true }, 'account_limited'],
    ['the network on', { network: true }, 'network'],
    ['no rollout', { rollout: 'none' }, 'network'],
    ['another exit', { exit: 7 }, 'error'],
    ['a new .auth-*', { temp: '.auth-x' }, 'auth_temp'],
    ['a foreign home', { plants: [{ in: 'home', path: 'plugins/x' }] }, 'foreign_home'],
  ])('is given with a run that faults: %s', async (_, turn, failure_class) => {
    const b = await hung(turn)
    b.look(app, codex(77))
    b.look(app)
    const stop = await failure(b.end())
    expect([stop.failure_class, besideOf(stop.cause)]).toEqual([failure_class, { seen: [one(77, 2)], more: 0 }])
    expect(JSON.stringify(stop)).not.toMatch(/secret|Users.person|Orca/)
  })

  it('is given with a run that is left past its time, and to a signal\'s handler as it is then', async () => {
    const b = await bench({ turn: { hang: true }, more: () => others })
    b.runner.begin()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'], now: AT })
    const stop = failure(b.exec({ timeoutMs: 9_000 }))
    await gate.at('codex')
    vi.advanceTimersByTime(2_000)
    expect(b.runner.interrupted()).not.toHaveProperty('beside')
    others = [app, codex(77)]
    vi.advanceTimersByTime(2_000)
    const then = b.runner.interrupted()!.beside
    vi.advanceTimersByTime(5_000)
    expect(await stop).toMatchObject({ exit: 6, failure_class: 'timeout' })
    expect(then, 'what was given is not written in again').toEqual({ seen: [one(77, 4)], more: 0 })
    const beside = { seen: [one(77, 4, 8)], more: 0 }
    expect([b.runner.left()!.beside, b.runner.interrupted()!.beside]).toEqual([beside, beside])
    expect([b.lines, sent(), fake.said('signals')]).toEqual([[], [], ''])
  })

  it('is not looked for on a stub', async () => {
    const b = await bench({ login: false, more: () => { throw new Error('the list was read') } })
    b.runner.begin()
    expect(await b.exec()).not.toHaveProperty('beside')
  })
})

describe('a brief codex beside a run with a login', () => {
  const MULTICA = proc(60, 'multica', { command: '' })
  // What Multica's daemon starts every 6 to 10 minutes, in the one shape known of it: another shape is a change here alone.
  const MULTICA_PATH = '/opt/homebrew/bin/codex'
  const MULTICA_LINE = `${MULTICA_PATH} --version`
  const AT = Date.UTC(2026, 10, 30, 10)
  /** A codex of Multica's, started so many seconds after the test's clock began, with its start as ps gives it: to the second. */
  const brief = (pid: number, s: number, command = MULTICA_LINE, argv0 = MULTICA_PATH): Proc =>
    proc(pid, 'codex', { ppid: 60, start: `Mon Nov 30 10:00:${String(s).padStart(2, '0')} 2026`, path: argv0, command })
  /** What is said of one that a single look saw, so many seconds after the test's clock began. */
  const once = (pid: number, s: number) => {
    const at = new Date(AT + s * 1000).toISOString()
    return { pid, first: at, last: at }
  }

  /** What is on the list beside the run. */
  let others: Proc[]
  beforeEach(() => {
    others = [MULTICA]
    // The looks, and when they are, are the test's: none is earlier or later on a busy Mac.
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'], now: AT })
  })

  /** A run that waits at the gate, with Multica on the list. Each look is 2 s after the one before. */
  async function hung() {
    const b = await bench({ turn: { hang: true }, more: () => others })
    b.runner.begin()
    const going = b.exec()
    // Each test asks how it ended: until then nobody does.
    going.catch(() => {})
    await gate.at('codex')
    const look = (...list: Proc[]): void => {
      others = list
      vi.advanceTimersByTime(2_000)
    }
    const end = (): Promise<CodexRun> => {
      gate.open('codex')
      return going
    }
    return { ...b, look, end }
  }

  it('is written down when one look sees it, and the pass goes on', async () => {
    const b = await hung()
    b.look(MULTICA, brief(77, 2))
    b.look(MULTICA)
    const run = await b.end()
    expect(run).toMatchObject({ status: 'ok' })
    expect(run).toHaveProperty('beside', { seen: [once(77, 2)], more: 0 })
    expect(b.lines).toEqual([])
  })

  it('is another Codex when a later look still sees it', async () => {
    const b = await hung()
    b.look(MULTICA, brief(77, 2))
    b.look(MULTICA, brief(77, 2))
    b.look(MULTICA)
    expect(await failure(b.end())).toMatchObject({ name: 'Stop', exit: 6, failure_class: 'other_codex', cause: { status: 'ok' } })
    expect(b.lines).toEqual(['Codex started beside the run · pid 77 · /opt/homebrew/bin/codex · parent 60 multica'])
  })

  it('is another Codex when its start is 2 s old at the first look that sees it', async () => {
    const b = await hung()
    b.look(MULTICA, brief(77, 0))
    b.look(MULTICA)
    expect(await failure(b.end())).toMatchObject({ name: 'Stop', exit: 6, failure_class: 'other_codex' })
    expect(b.lines).toEqual(['Codex started beside the run · pid 77 · /opt/homebrew/bin/codex · parent 60 multica'])
  })

  it('is aged by the looks that see it where its start cannot be read', async () => {
    const b = await hung()
    const unread = { ...brief(77, 2), start: '' }
    b.look(MULTICA, unread)
    expect([b.runner.interrupted()!.beside, b.lines]).toEqual([{ seen: [once(77, 2)], more: 0 }, []])
    b.look(MULTICA, unread)
    b.look(MULTICA)
    expect(await failure(b.end())).toMatchObject({ name: 'Stop', exit: 6, failure_class: 'other_codex' })
    expect(b.lines).toEqual(['Codex started beside the run · pid 77 · /opt/homebrew/bin/codex · parent 60 multica'])
  })

  it('is written down when its start is 1 s old', async () => {
    const b = await hung()
    b.look(MULTICA, brief(77, 1))
    b.look(MULTICA)
    expect(await b.end()).toHaveProperty('beside', { seen: [once(77, 2)], more: 0 })
    expect(b.lines).toEqual([])
  })

  it.each(['--help exec', 'exec --version', '--version --yolo', 'app-server'])('is another Codex at once: codex %s', async (args) => {
    const b = await hung()
    b.look(MULTICA, brief(77, 2, `${MULTICA_PATH} ${args}`))
    expect(b.lines).toEqual(['Codex started beside the run · pid 77 · /opt/homebrew/bin/codex · parent 60 multica'])
    b.look(MULTICA)
    expect(await failure(b.end())).toMatchObject({ name: 'Stop', exit: 6, failure_class: 'other_codex' })
  })

  it('is brief with a path that holds spaces', async () => {
    const b = await hung()
    const app = '/Applications/Some App.app/Contents/Resources/codex'
    b.look(MULTICA, brief(77, 2, `${app} --version`, app))
    b.look(MULTICA)
    expect(await b.end()).toHaveProperty('beside', { seen: [once(77, 2)], more: 0 })
    expect(b.lines).toEqual([])
  })

  it("is waited for at the run's end, as Orca's are", async () => {
    const b = await hung()
    // A process of the test's, at the gate, that the list has as Multica's: the wait for its end is a real one.
    const child = spawn(fake.file, ['beside', 'a', 'stays'], { cwd: dir, stdio: ['pipe', 'pipe', 'ignore'] })
    await gate.at('a')
    const a = brief(child.pid!, 0)
    others = [MULTICA, a]
    const waited: number[] = []
    seen.onWait = (pid) => {
      waited.push(pid)
      others = [MULTICA]
      gate.open('a')
    }
    const run = await b.end()
    expect(run).toMatchObject({ status: 'ok' })
    expect(run).toHaveProperty('beside', { seen: [once(a.pid, 0)], more: 0 })
    expect([waited, seen.swept, b.lines]).toEqual([[a.pid], [b.root], []])
  })

  it("is not waited for at the run's end when it is 2 s old there: it is another Codex", async () => {
    const b = await hung()
    b.look(MULTICA)
    others = [MULTICA, brief(77, 0)]
    // pid 77 is a made-up one: a wait that is wrong gives up at once.
    seen.impatient = true
    const waited: number[] = []
    seen.onWait = (pid) => waited.push(pid)
    expect(await failure(b.end())).toMatchObject({ name: 'Stop', exit: 6, failure_class: 'other_codex' })
    expect([waited, b.lines[0]]).toEqual([[], 'Codex started beside the run · pid 77 · /opt/homebrew/bin/codex · parent 60 multica'])
  })

  it('is waited for before a run, as any other', async () => {
    others = [MULTICA, brief(77, 0)]
    const b = await bench({ more: () => others })
    b.runner.begin()
    expect(await failure(b.exec())).toMatchObject({ name: 'Stop', exit: 6, failure_class: 'other_codex', message: 'Codex still runs · pid 77: pass stopped' })
    expect([fake.starts(), b.taken(), b.lines]).toEqual([[], '', ['waiting for Codex · pid 77 · up to 10 min']])
  })
})

describe("a short codex of Harness's own daemon beside a run with a login", () => {
  const DAEMON = proc(66861, 'harnessd-edge', { command: '' })
  const AT = Date.UTC(2026, 10, 30, 10)
  /** So many seconds after the test's clock began, as ps gives a start: to the second, in UTC. */
  const lstart = (s: number): string => {
    const [day, date, month, year, time] = new Date(AT + s * 1000).toUTCString().replace(',', '').split(' ')
    return `${day} ${month} ${date!.replace(/^0/, ' ')} ${time} ${year}`
  }
  /** A codex the daemon started so many seconds after the test's clock began. Its home is not known, as that of the one a
   *  pass stopped on was. */
  const short = (pid: number, s: number, more: Partial<Proc> = {}): Proc =>
    proc(pid, 'codex', { ppid: DAEMON.pid, start: lstart(s), command: 'codex app-server', ...more })
  const once = (pid: number, s: number, last = s) => ({ pid, first: new Date(AT + s * 1000).toISOString(), last: new Date(AT + last * 1000).toISOString() })
  /** What is said of one passed by at a look so many seconds after the test's clock began. */
  const passed = (pid: number, s: number): string =>
    `Codex passed by · ${new Date(AT + s * 1000).toISOString()} · pid ${pid} · parent ${DAEMON.pid} harnessd-edge · Harness's own, short`

  let others: Proc[]
  beforeEach(() => {
    others = [DAEMON]
    // The looks, and when they are, are the test's: none is earlier or later on a busy Mac.
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'], now: AT })
  })

  /** A run that waits at the gate, with the daemon on the list. Each look is 2 s after the one before. */
  async function hung() {
    const b = await bench({ turn: { hang: true }, more: () => others })
    b.runner.begin()
    const going = b.exec()
    // Each test asks how it ended: until then nobody does.
    going.catch(() => {})
    await gate.at('codex')
    const look = (...list: Proc[]): void => {
      others = list
      vi.advanceTimersByTime(2_000)
    }
    const end = (): Promise<CodexRun> => {
      gate.open('codex')
      return going
    }
    return { ...b, look, end }
  }

  it('is passed by when one look sees it, said so once with its time and parent, and the pass goes on', async () => {
    const b = await hung()
    b.look(DAEMON, short(77, 2))
    b.look(DAEMON)
    const run = await b.end()
    expect(run).toMatchObject({ status: 'ok' })
    expect(run).toHaveProperty('beside', { seen: [once(77, 2)], more: 0 })
    expect(b.lines).toEqual([passed(77, 2)])
    expect(JSON.stringify([run, b.lines])).not.toContain('app-server')
  })

  it("is said so once though the run's end sees it again, and is waited for there", async () => {
    const b = await hung()
    // A process of the test's, at the gate, that the list has as the daemon's: the wait for its end is a real one.
    const child = spawn(fake.file, ['beside', 'a', 'stays'], { cwd: dir, stdio: ['pipe', 'pipe', 'ignore'] })
    await gate.at('a')
    const a = short(child.pid!, 2)
    b.look(DAEMON, a)
    const waited: number[] = []
    seen.onWait = (pid) => {
      waited.push(pid)
      others = [DAEMON]
      gate.open('a')
    }
    const run = await b.end()
    expect(run).toMatchObject({ status: 'ok', beside: { seen: [once(a.pid, 2)], more: 0 } })
    expect([waited, b.lines]).toEqual([[a.pid], [passed(a.pid, 2)]])
  })

  it.each([2, 30, 59])('is passed by when its start is %i s old at the look that sees it', async (age) => {
    const b = await hung()
    b.look(DAEMON, short(77, 2 - age))
    b.look(DAEMON)
    expect(await b.end()).toMatchObject({ status: 'ok', beside: { seen: [once(77, 2)], more: 0 } })
    expect(b.lines).toEqual([passed(77, 2)])
  })

  it('is passed by at each look under 60 s, Harness\'s longest bound on a codex it runs, and said so once', async () => {
    const b = await hung()
    // Looks at 2 s to 60 s: the last sees it 58 s old.
    for (let look = 0; look < 30; look++) b.look(DAEMON, short(77, 2))
    b.look(DAEMON)
    expect(await b.end()).toMatchObject({ status: 'ok', beside: { seen: [once(77, 2, 60)], more: 0 } })
    expect(b.lines).toEqual([passed(77, 2)])
  })

  it('stops the pass when a look sees it at 60 s', async () => {
    const b = await hung()
    for (let look = 0; look < 31; look++) b.look(DAEMON, short(77, 2))
    b.look(DAEMON)
    expect(await failure(b.end())).toMatchObject({ name: 'Stop', exit: 6, failure_class: 'other_codex', cause: { status: 'ok' } })
    expect(b.lines).toEqual([passed(77, 2), 'Codex started beside the run · pid 77 · codex · parent 66861 harnessd-edge'])
  })

  it.each([60, 61, 600])('stops the pass when its start is %i s old at the first look that sees it', async (age) => {
    const b = await hung()
    b.look(DAEMON, short(77, 2 - age))
    b.look(DAEMON)
    expect(await failure(b.end())).toMatchObject({ name: 'Stop', exit: 6, failure_class: 'other_codex' })
    expect(b.lines).toEqual(['Codex started beside the run · pid 77 · codex · parent 66861 harnessd-edge'])
  })

  it('stops the pass where its start cannot be read: no parent is known to be older', async () => {
    const b = await hung()
    b.look(DAEMON, { ...short(77, 2), start: '' })
    b.look(DAEMON)
    expect(await failure(b.end())).toMatchObject({ name: 'Stop', exit: 6, failure_class: 'other_codex' })
    expect(b.lines).toEqual(['Codex started beside the run · pid 77 · codex · parent 66861 harnessd-edge'])
  })

  it.each(['harnessd', 'harnessd-edgex', 'xharnessd-edge', 'Harnessd-edge'])('stops the pass when its parent is named %s', async (name) => {
    const b = await hung()
    const parent = { ...DAEMON, name }
    b.look(parent, short(77, 2))
    b.look(parent)
    expect(await failure(b.end())).toMatchObject({ name: 'Stop', exit: 6, failure_class: 'other_codex' })
    expect(b.lines).toEqual([`Codex started beside the run · pid 77 · codex · parent 66861 ${name}`])
  })

  it.each<[string, Proc[]]>([
    ["the daemon's pid is used again: it is younger than its child", [{ ...DAEMON, start: lstart(3) }, short(77, 2)]],
    ["the daemon's pid is on the list twice", [DAEMON, proc(66861, 'zsh'), short(77, 2)]],
  ])('stops the pass where %s', async (_, list) => {
    const b = await hung()
    b.look(...list)
    b.look(DAEMON)
    expect(await failure(b.end())).toMatchObject({ name: 'Stop', exit: 6, failure_class: 'other_codex' })
    expect(b.lines).toHaveLength(1)
    expect(b.lines[0]).toMatch(/^Codex started beside the run · pid 77 · codex · parent 66861/)
  })

  it('is waited for before a run, as any other', async () => {
    others = [DAEMON, short(77, -30)]
    const b = await bench({ more: () => others })
    b.runner.begin()
    expect(await failure(b.exec())).toMatchObject({ name: 'Stop', exit: 6, failure_class: 'other_codex', message: 'Codex still runs · pid 77: pass stopped' })
    expect([fake.starts(), b.taken(), b.lines]).toEqual([[], '', ['waiting for Codex · pid 77 · up to 10 min']])
  })
})

/** How a run ended, and what the pass makes of it. */
const ENDS: [string, FakeTurn, { exit?: number; failure_class: string; reason?: string }][] = [
  ['an account limit', { limit: true }, { exit: 3, failure_class: 'account_limited' }],
  ['a rejected login', { rejected: true }, { exit: 6, failure_class: 'login_rejected' }],
  ['a reroute', { reroute: 'gpt-6.2-lite' }, { exit: 5, failure_class: 'serving_substitution', reason: 'model' }],
  ['another model', { model: 'other' }, { exit: 5, failure_class: 'serving_substitution', reason: 'model' }],
  ['another sandbox', { profile: ':workspace' }, { exit: 5, failure_class: 'serving_substitution', reason: 'sandbox' }],
  ['the network on', { network: true }, { exit: 5, failure_class: 'network' }],
  ['no rollout', { rollout: 'none' }, { exit: 5, failure_class: 'network' }],
  ['a rollout with no settings', { rollout: 'bare' }, { exit: 5, failure_class: 'network' }],
  ['a rollout torn in its last line', { rollout: 'torn' }, { failure_class: 'error' }],
  ['an error of the server', { failed: 'stream closed', exit: 1 }, { exit: 3, failure_class: 'unknown_error' }],
  ['an access that is denied', { failed: 'unexpected status 403 Forbidden: {"detail":{"code":"codex_workspace_access_denied"}}, url: https://x.invalid/responses', exit: 1 },
    { exit: 3, failure_class: 'unknown_error' }],
  ['an error in words of nobody', { failed: 'quince marmalade', exit: 1 }, { exit: 3, failure_class: 'unknown_error' }],
  ['the network away', { failed: 'workspace routing discovery failed', exit: 1 }, { exit: 3, failure_class: 'offline' }],
  ['the network away past its time', { failed: 'workspace routing discovery timed out', exit: 1 }, { exit: 3, failure_class: 'offline' }],
  ['another exit', { exit: 7 }, { failure_class: 'error' }],
  ['a foreign home', { plants: [{ in: 'home', path: 'plugins/x' }] }, { exit: 6, failure_class: 'foreign_home' }],
  ['a changed home', { plants: [{ in: 'home', path: 'config.toml', text: 'model = "gpt-6.2-sol"\n' }] }, { exit: 6, failure_class: 'home_changed' }],
  ['another skill', { plants: [{ in: 'home', path: 'skills/x/SKILL.md' }] }, { exit: 6, failure_class: 'home_changed' }],
  // Each before the next: what is told is the first that a person must act on.
  ['the network on, and a reroute', { network: true, reroute: 'gpt-6.2-lite' }, { exit: 5, failure_class: 'network' }],
  ['the network on, and an account limit', { network: true, limit: true }, { exit: 5, failure_class: 'network' }],
  ['the network on, and a rejected login', { network: true, rejected: true }, { exit: 5, failure_class: 'network' }],
  ['the network on, and a foreign home', { network: true, plants: [{ in: 'home', path: 'plugins/x' }] }, { exit: 5, failure_class: 'network' }],
  ['the network on, and another exit', { network: true, exit: 1 }, { exit: 5, failure_class: 'network' }],
  ['no settings, and an account limit', { rollout: 'bare', limit: true }, { exit: 5, failure_class: 'network' }],
  ['no rollout, and an account limit', { rollout: 'none', limit: true, exit: 1 }, { exit: 3, failure_class: 'account_limited' }],
  ['no rollout, and a rejected login', { rollout: 'none', rejected: true, exit: 1 }, { exit: 6, failure_class: 'login_rejected' }],
  ['no rollout, and a reroute', { rollout: 'none', reroute: 'gpt-6.2-lite' }, { exit: 5, failure_class: 'network' }],
  ['a foreign home, and an account limit', { limit: true, plants: [{ in: 'home', path: 'plugins/x' }] }, { exit: 6, failure_class: 'foreign_home' }],
  ['an account limit, and a reroute', { limit: true, reroute: 'gpt-6.2-lite' }, { exit: 3, failure_class: 'account_limited' }],
  ['the network on, and an error of nobody', { network: true, failed: 'quince', exit: 1 }, { exit: 5, failure_class: 'network' }],
  ['no rollout, and an error of nobody', { rollout: 'none', failed: 'quince', exit: 1 }, { exit: 5, failure_class: 'network' }],
  ['a foreign home, and an error of nobody', { failed: 'quince', plants: [{ in: 'home', path: 'plugins/x' }] }, { exit: 6, failure_class: 'foreign_home' }],
  ['a reroute, and an error of nobody', { failed: 'quince', reroute: 'gpt-6.2-lite' }, { exit: 5, failure_class: 'serving_substitution', reason: 'model' }],
  ['another sandbox, and an error of nobody', { failed: 'quince', profile: ':workspace' }, { exit: 5, failure_class: 'serving_substitution', reason: 'sandbox' }],
  ['a rollout torn in its last line, and an error of nobody', { rollout: 'torn', failed: 'quince' }, { exit: 3, failure_class: 'unknown_error' }],
]

/** What only a run with a login can end in. */
const LOGIN_ENDS: typeof ENDS = [
  // The login's folder is shared with the account's own Codex (#5468), whose refresh writes one and renames it: it pauses the pass.
  ['a new .auth-*', { temp: '.auth-Ab1xYz' }, { exit: 3, failure_class: 'auth_temp' }],
  ['a link replaced by a file', { login: 'replaced' }, { exit: 6, failure_class: 'link_replaced' }],
  ['a link that leads elsewhere', { login: 'elsewhere' }, { exit: 6, failure_class: 'link_replaced' }],
  ['a link that is gone', { login: 'gone' }, { exit: 6, failure_class: 'link_replaced' }],
  ['the network on, and a new .auth-*', { network: true, temp: '.auth-x' }, { exit: 5, failure_class: 'network' }],
  ['a new .auth-*, and an account limit', { limit: true, temp: '.auth-x' }, { exit: 3, failure_class: 'auth_temp' }],
  ['a link replaced, and a rejected login', { rejected: true, login: 'replaced' }, { exit: 6, failure_class: 'link_replaced' }],
]

describe('the end of a run', () => {
  describe.each(SIDES)('with %s', (_, login) => {
    it.each(login ? [...ENDS, ...LOGIN_ENDS] : ENDS)('%s is told by its own word, and none is tried again', async (_, turn, what) => {
      const b = await bench({ login, turn })
      b.runner.begin()
      const { exit, failure_class, reason, name } = await failure(b.exec())
      expect({ exit, failure_class, reason }).toEqual({ exit: undefined, reason: undefined, ...what })
      expect(name).toBe(what.exit === undefined ? 'Error' : 'Stop')
      expect(fake.starts()).toHaveLength(1)
      expect(b.taken()).toBe('line\n')
      expect([b.run.held, b.runner.left(), fake.said('signals')]).toEqual([false, null, ''])
      const home = /^(foreign_home|home_changed)$/.test(failure_class!) || turn.plants?.some((one) => one.in === 'home')
      if (home) expect(() => b.reopen(login ? auth : null)).toThrow('not its own')
      else expect(b.record()).toBeNull()
    })

    it.each<[string, () => string]>([['the binary', () => fake.file], ['a helper beside it', () => fake.helper]])(
      'a pinned file that changed as the run went on ends the pass, by its own word, and leaves the home and the login as a pass that ends does: %s', async (_, file) => {
        fake.own()
        const b = await bench({ login, turn: { text: 'A', steps: [{ exec: `echo >> '${file()}'` }] } })
        b.runner.begin()
        const stop = await failure(b.exec())
        expect(stop).toMatchObject({ name: 'Stop', exit: 6, failure_class: 'codex_changed', message: 'codex changed', cause: { answer: 'A' } })
        expect([b.record(), b.run.held, b.lines]).toEqual([null, false, []])
        // Nothing of it starts again, and no line is written for it.
        expect(await failure(b.exec({ turn: 2 }))).toMatchObject({ exit: 6, failure_class: 'codex_changed' })
        expect([fake.starts().length, b.taken()]).toEqual([1, 'line\n'])
        // The home is nobody's: it is not retired, and the link goes with the pass.
        b.runner.end()
        expect(existsSync(join(b.home.dir, 'auth.json'))).toBe(false)
        expect(b.reopen(login ? auth : null).dir).toBe(b.home.dir)
      })

    it('a pinned file that changed, where another thing is wrong too, is told beside it', async () => {
      const b = await bench({ login, turn: { network: true, steps: [{ exec: `echo >> '${fake.helper}'` }] } })
      b.runner.begin()
      expect(await failure(b.exec())).toMatchObject({ exit: 5, failure_class: 'network' })
      expect(b.lines).toContain('codex changed')
    })

    it('a run that failed has what it did as its cause', async () => {
      const b = await bench({ login })
      const ends: [FakeTurn, object][] = [
        [{ reroute: 'gpt-6.2-lite', text: 'A' }, { served: 'gpt-6.2-lite', answer: 'A' }], [{ network: true }, { model: MODEL, fault: { what: 'network' } }],
        [{ exit: 7, text: 'B' }, { answer: 'B', usage: { input_tokens: 600 } }], [{ limit: true }, { limited: true }],
      ]
      b.runner.begin()
      for (const [i, [turn, cause]] of ends.entries()) {
        fake.plan({ turns: { '*': turn } })
        expect((await failure(b.exec({ run: another(b, `cause-${i}`) }))).cause).toMatchObject(cause)
      }
      fake.plan({ turns: { '*': { text: 'C', plants: [{ in: 'home', path: 'plugins/x' }] } } })
      expect((await failure(b.exec({ run: another(b, 'cause-x') }))).cause, 'what a run that left the home foreign did is kept').toMatchObject({ answer: 'C' })
    })

    it('a run that was not given all it must is given as it is, to be counted', async () => {
      const b = await bench({ login, turn: { missing: 'dial' } })
      b.runner.begin()
      expect(await b.exec()).toMatchObject({ status: 'unlisted', fault: { class: 'unlisted', what: 'dial cut' } })
      fake.plan({ turns: { '*': { effort: 'high' } } })
      expect(await b.exec({ run: another(b, 'second') })).toMatchObject({ status: 'unlisted', fault: { class: 'unlisted', what: 'effort' } })
    })

    it('so is one that ended in an error of nobody too, which is why no other case starts', async () => {
      const b = await bench({ login, turn: { missing: 'dial', failed: 'quince', exit: 1 } })
      b.runner.begin()
      expect(await b.exec()).toMatchObject({ status: 'unlisted', fault: { class: 'unlisted', what: 'dial cut' } })
    })

    it('a run that is whole is none of those that ended in an error', async () => {
      const b = await bench({ login, turn: { retried: 'stream closed' } })
      b.runner.begin()
      expect(await b.exec()).toMatchObject({ status: 'ok', fault: null })
      for (const [i, retried] of ['unexpected status 401 Unauthorized: ', 'rate limit exceeded: You’ve hit your usage limit. Try again later.'].entries()) {
        fake.plan({ turns: { '*': { retried } } })
        expect(await b.exec({ run: another(b, `retried-${i}`) })).toMatchObject({ status: 'ok', fault: null, limited: false })
        fake.plan({ turns: { '*': { retried, exit: 1 } } })
        expect(await failure(b.exec({ run: another(b, `exited-${i}`) }))).toMatchObject({ name: 'Error', failure_class: 'error', message: 'codex exited 1' })
        fake.plan({ turns: { '*': { retried, rollout: 'none' } } })
        expect(await failure(b.exec({ run: another(b, `none-${i}`) }))).toMatchObject({ exit: 5, failure_class: 'network' })
      }
    })

    // Why it ended may be the account's or the login's too.
    it.each<[string, FakeTurn, NodeJS.Signals]>([
      ['killed by somebody', {}, 'SIGKILL'], ['ended at a signal of somebody', {}, 'SIGTERM'], ['killed, with its rollout torn', { rollout: 'torn' }, 'SIGKILL'],
    ])('one that ended by itself with no end of its turn, and no word of why, ends the pass as an error of nobody does: %s', async (_, turn, signal) => {
      const b = await bench({ login, turn: { ...turn, hang: true } })
      b.runner.begin()
      const stop = failure(b.exec())
      const pid = await gate.at('codex')
      process.kill(pid, signal)
      expect(await stop).toMatchObject({ name: 'Stop', exit: 3, failure_class: 'unknown_error', message: 'Codex ended in an error that is not known' })
      expect([fake.starts().length, b.lines, b.record(), b.run.held]).toEqual([1, [], null, false])
    })

    it('what one that ended so was given comes before it', async () => {
      const b = await bench({ login, turn: { hang: true, profile: ':workspace' } })
      b.runner.begin()
      const stop = failure(b.exec())
      const pid = await gate.at('codex')
      process.kill(pid, 'SIGKILL')
      expect(await stop).toMatchObject({ exit: 5, failure_class: 'serving_substitution' })
    })

    it("says no path and no word of the server's in what it stops with", async () => {
      const b = await bench({ login, turn: { failed: 'mail fake@example.invalid', exit: 1 } })
      b.runner.begin()
      expect(await failure(b.exec())).toMatchObject({ message: 'Codex ended in an error that is not known' })
      fake.plan({ turns: { '*': { reroute: 'gpt-6.2-lite' } } })
      expect(await failure(b.exec({ run: another(b, 'second') }))).toMatchObject({ message: `served model gpt-6.2-lite != requested ${MODEL}` })
    })

    it('reads the rollout of its own thread, through no link', async () => {
      const b = await bench({ login })
      b.runner.begin()
      const { thread } = await b.exec()
      fake.plan({ turns: { '*': { text: 'Two.' } } })
      expect(await b.exec({ run: another(b, 'second') })).toMatchObject({ answer: 'Two.' })
      const next = { turn: 2, thread } as const
      expect(await b.exec({ ...next, run: another(b, 'third') })).toMatchObject({ answer: 'Two.', thread })
      const day = join(b.home.dir, 'threads', '2026', '11', '30')
      const file = join(day, readdirSync(day).find((name) => name.includes(thread!))!)
      const fourth = another(b, 'fourth')
      // Not before: a link there is foreign, and starts nothing.
      seen.atStart = () => {
        renameSync(file, join(dir, 'elsewhere.jsonl'))
        symlinkSync(join(dir, 'elsewhere.jsonl'), file)
      }
      fake.plan({ turns: { '*': { rollout: 'none' } } })
      expect(await failure(b.exec({ ...next, run: fourth }))).toMatchObject({ failure_class: 'network' })
      expect(b.lines).toContain('threads in the home has what leads to another folder')
    })
  })

  const TEMP = 'a new .auth-* is beside the login'
  const LINK = 'auth.json is not the link to the login'
  const PLUGINS = 'the home has a plugins folder'
  const foreign: NonNullable<FakeTurn['plants']> = [{ in: 'home', path: 'plugins/x' }]
  // What is told is the first that a person must act on, and all else is told beside it: it may be told by nothing else.
  it.each<[string, FakeTurn, { exit: number; failure_class: string; message: string }, string[]]>([
    ['a foreign home and a new .auth-*', { plants: foreign, temp: '.auth-x' }, { exit: 6, failure_class: 'foreign_home', message: PLUGINS }, [TEMP]],
    ['a foreign home and a link replaced', { plants: foreign, login: 'replaced' }, { exit: 6, failure_class: 'foreign_home', message: PLUGINS }, [LINK]],
    ['another skill, a link replaced and a new .auth-*', { plants: [{ in: 'home', path: 'skills/x' }], login: 'replaced', temp: '.auth-x' },
      { exit: 6, failure_class: 'home_changed', message: 'a skill · added' }, [LINK, TEMP]],
    ['a link replaced and a new .auth-*', { login: 'replaced', temp: '.auth-x' }, { exit: 6, failure_class: 'link_replaced', message: LINK }, [TEMP]],
    ['the network on, and a foreign home', { network: true, plants: foreign }, { exit: 5, failure_class: 'network', message: 'the network was not shown to be off' }, [PLUGINS]],
    ['the network on, and all of it', { network: true, plants: foreign, login: 'gone', temp: '.auth-x' },
      { exit: 5, failure_class: 'network', message: 'the network was not shown to be off' }, [PLUGINS, LINK, TEMP]],
    ['a new .auth-* alone', { temp: '.auth-x' }, { exit: 3, failure_class: 'auth_temp', message: TEMP }, []],
  ])('%s is told by its own word, each', async (_, turn, what, lines) => {
    const b = await bench({ turn })
    b.runner.begin()
    expect(await failure(b.exec())).toMatchObject(what)
    expect(b.lines).toEqual(lines)
  })

  it('another Codex beside a run is told too, where its home is foreign', async () => {
    let began = false
    seen.atStart = () => { began = true }
    const b = await bench({ turn: { plants: foreign }, more: () => began && ended().length === 0 ? [proc(79, 'codex')] : [] })
    b.runner.begin()
    expect(await failure(b.exec())).toMatchObject({ exit: 6, failure_class: 'foreign_home' })
    expect(b.lines).toEqual(['Codex started beside the run · pid 79 · codex · parent 1', 'another Codex ran beside this one'])
  })

  it('another Codex beside a run stops the pass, and a new .auth-*, which alone pauses it, is told beside it', async () => {
    let began = false
    seen.atStart = () => { began = true }
    const b = await bench({ turn: { temp: '.auth-x' }, more: () => began && ended().length === 0 ? [proc(79, 'codex')] : [] })
    b.runner.begin()
    expect(await failure(b.exec())).toMatchObject({ exit: 6, failure_class: 'other_codex' })
    expect(b.lines).toEqual(['Codex started beside the run · pid 79 · codex · parent 1', TEMP])
  })

  it.each(SIDES)('follows no link to a folder among the rollouts, with %s: what is there may be all there is', async (_, login) => {
    const b = await bench({ login, turn: { rollout: 'none' } })
    b.runner.begin()
    const thread = '01a22b2f-556b-7d73-a9ad-109418d03ad0'
    writeFileSync(join(dir, 'nothing', `rollout-2026-11-30T10-00-00-${thread}.jsonl`), '{"type":"session_meta","payload":{"cli_version":"0.1.0"}}\n')
    seen.atStart = () => symlinkSync(join(dir, 'nothing'), join(b.home.dir, 'threads', 'x'))
    // Found there, it would be read: the run would have the version it says.
    const { cause } = await failure(b.exec({ thread, turn: 2, run: b.run }))
    expect((cause as CodexRun).codex_version).toBeNull()
  })

  it("what a stub's run left is told beside the network too", async () => {
    const b = await bench({ login: false, turn: { network: true, plants: [...foreign, { in: 'home', path: 'auth.json' }] } })
    b.runner.begin()
    expect(await failure(b.exec())).toMatchObject({ exit: 5, failure_class: 'network' })
    expect(b.lines).toEqual([PLUGINS, "a stub's home holds no auth.json"])
  })

  describe('the end of a pass in a home that is retired', () => {
    /** A pass whose home is foreign, by now. */
    async function retired() {
      const b = await bench({ turn: { plants: foreign } })
      b.runner.begin()
      expect(await failure(b.exec())).toMatchObject({ failure_class: 'foreign_home' })
      b.lines.length = 0
      return b
    }
    const came = (): void => writeFileSync(join(dirname(auth), '.auth-later'), '')
    const replaced = (b: Bench): void => {
      unlinkSync(link(b))
      writeFileSync(link(b), '{}\n')
    }

    it.each<[string, (b: Bench) => void, string, string, string[]]>([
      ['a link replaced', replaced, 'link_replaced', LINK, []], ['a link replaced and a new .auth-*', (b) => { came(); replaced(b) }, 'link_replaced', LINK, [TEMP]],
    ])('tells %s, and touches nothing', async (_, change, failure_class, message, lines) => {
      const b = await retired()
      change(b)
      const before = [tree(b.home.dir), tree(dirname(auth))]
      expect(await failure(() => b.runner.end())).toMatchObject({ name: 'Stop', exit: 6, failure_class, message })
      expect([tree(b.home.dir), tree(dirname(auth))]).toEqual(before)
      expect(b.lines).toEqual(lines)
    })

    it('tells a new .auth-* alone, and touches nothing', async () => {
      const b = await retired()
      came()
      const before = [tree(b.home.dir), tree(dirname(auth))]
      expect(b.runner.end()).toBe(true)
      expect([tree(b.home.dir), tree(dirname(auth)), b.lines]).toEqual([...before, [TEMP]])
    })

    it('tells nothing where there is nothing, and touches nothing', async () => {
      const b = await retired()
      const before = [tree(b.home.dir), tree(dirname(auth))]
      b.runner.end()
      expect([tree(b.home.dir), tree(dirname(auth)), b.lines]).toEqual([...before, []])
    })
  })

  it.each<[string, FakeTurn, string[]]>([
    ['as it was', {}, ['', 'its start', 'none']],
    // A runner that is killed between the two leaves a home no pass goes on in.
    ['foreign', { plants: foreign }, ['', 'its start', 'retired']],
  ])('the mark of a home that is %s has the run until it has what comes after it', async (_, turn, marks) => {
    const b = await bench({ turn })
    b.runner.begin()
    seen.marks.length = 0
    await b.exec().catch(() => {})
    const said = seen.marks.map(({ made, running }) => made === 'retired' ? made : running === null ? 'none' : running.start === '' ? '' : 'its start')
    expect(said).toEqual(marks)
  })

  it('a foreign home after a run keeps what is there, the link and the login too', async () => {
    const b = await bench({ turn: { plants: [{ in: 'home', path: 'plugins/x' }] } })
    b.runner.begin()
    await failure(b.exec())
    b.runner.end()
    expect([isLink(b), readFileSync(auth, 'utf8')]).toEqual([true, LOGIN])
    for (const name of ['plugins/x', 'config.toml', 'installation_id', 'skills/dial/SKILL.md', 'threads/2026/11/30']) expect(existsSync(join(b.home.dir, name)), name).toBe(true)
  })

  it.each<[string, FakeTurn, object]>([
    ['a run', { hang: true }, { exit: 5, failure_class: 'network' }],
    // It has ended before there is a rollout to look for.
    ['a limit', { hang: true, limit: true, rollout: 'none' }, { exit: 6, failure_class: 'foreign_home', message: 'the home cannot be read' }],
  ])('a home that cannot be entered by then is told by a word of its own, with no path: after %s', async (_, turn, what) => {
    const b = await bench({ turn })
    const second = another(b, 'second')
    b.runner.begin()
    const stop = failure(b.exec())
    await gate.at('codex')
    chmodSync(b.home.dir, 0o000)
    gate.open('codex')
    try {
      expect(await stop).toMatchObject({ name: 'Stop', ...what })
      expect([b.run.held, b.runner.left()]).toEqual([false, null])
      expect(b.lines.join('\n')).not.toContain(dir)
      expect(await failure(b.exec({ run: second }))).toMatchObject({ exit: 6, failure_class: 'foreign_home' })
      expect(fake.starts()).toHaveLength(1)
    } finally {
      chmodSync(b.home.dir, 0o700)
    }
  })

  it('a home that cannot be entered before a run starts nothing, and is told with no path', async () => {
    const b = await bench()
    b.runner.begin()
    chmodSync(b.home.dir, 0o000)
    try {
      expect(await failure(b.exec())).toMatchObject({ name: 'Stop', exit: 6 })
      expect([fake.starts(), b.taken()]).toEqual([[], ''])
    } finally {
      chmodSync(b.home.dir, 0o700)
    }
  })

  it('counts the names beside the login after each run, and one there before is none', async () => {
    const b = await bench()
    b.runner.begin()
    const before = tree(dirname(auth))
    expect(await b.exec()).toMatchObject({ status: 'ok' })
    expect(tree(dirname(auth))).toEqual(before)
    fake.plan({ turns: { '*': { temp: '.auth-new' } } })
    expect(await failure(b.exec({ run: another(b, 'second') }))).toMatchObject({ exit: 3, failure_class: 'auth_temp' })
    expect(tree(dirname(auth)), 'nothing there is removed').toMatchObject(before)
    expect(existsSync(join(dirname(auth), '.auth-new'))).toBe(true)
  })

  it('names that cannot be read are not none', async () => {
    const b = await bench()
    b.runner.begin()
    seen.atStart = () => chmodSync(dirname(auth), 0o000)
    const stop = await failure(b.exec())
    chmodSync(dirname(auth), 0o755)
    expect(stop).toMatchObject({ exit: 3, failure_class: 'auth_temp' })
  })

  it("a login rewritten by another's refresh goes on", async () => {
    const b = await bench({ turn: { refreshed: true } })
    b.runner.begin()
    const was = inode(auth)
    expect(await b.exec()).toMatchObject({ status: 'ok' })
    expect(inode(auth)).not.toBe(was)
    expect(await b.exec({ run: another(b, 'second') })).toMatchObject({ status: 'ok' })
    b.runner.end()
    expect([existsSync(link(b)), readFileSync(auth, 'utf8')]).toEqual([false, '{"dummy":"refreshed"}\n'])
  })

  it('a link replaced by a file stops and deletes nothing: the file, the login and all else stay', async () => {
    const b = await bench({ turn: { login: 'replaced' } })
    b.runner.begin()
    const before = tree(dirname(auth))
    await failure(b.exec())
    expect(await failure(() => b.runner.end())).toMatchObject({ exit: 6, failure_class: 'link_replaced' })
    expect(readFileSync(link(b), 'utf8')).toBe('{"dummy":"a file"}\n')
    expect(tree(dirname(auth))).toEqual(before)
  })
})

/** What Codex 0.172.0 said before it ended with 1 in a seatbelt, where it made no request (2026-11-30). */
const HELPER = "Error: thread/start: thread/start failed: error creating thread: failed to load AGENTS.md instructions for environment `local`: fs sandbox helper failed "
  + 'with status exit status: 71: sandbox-exec: sandbox_apply: Operation not permitted (code -32603)'
const REFUSED = `Reading additional input from stdin...\n2026-11-30T16:22:20.207961Z ERROR codex_core::session: Failed to create session\n${HELPER}\n\n`

describe('what a run said before it ended, where it is told as the network', () => {
  describe.each(SIDES)('with %s', (_, login) => {
    it('its last line is told to the person, and is in nothing it stops with: the network comes first as ever', async () => {
      const b = await bench({ login, turn: { dies: REFUSED } })
      b.runner.begin()
      const { cause, ...stop } = await failure(b.exec())
      expect(stop).toEqual({ name: 'Stop', message: 'the network was not shown to be off', exit: 5, failure_class: 'network', reason: undefined })
      expect(b.lines).toEqual([`codex said · ${HELPER}`])
      expect(JSON.stringify(cause)).not.toContain('AGENTS.md')
    })

    it('so it is where the run left a rollout that does not show it', async () => {
      const b = await bench({ login, turn: { rollout: 'bare', says: 'one\ntwo\n', exit: 1 } })
      b.runner.begin()
      expect(await failure(b.exec())).toMatchObject({ failure_class: 'network' })
      expect(b.lines).toEqual(['codex said · two'])
    })

    it.each<[string, (b: Bench) => string, string]>([
      ['the home', (b) => `no ${b.home.dir}/config.toml: gone`, 'no <path> gone'],
      ['the home, by the other name of its folder', (b) => `no ${b.home.dir.replace(/^\/private/, '')}`, 'no <path>'],
      ["the run's root", (b) => `in ${b.root} there`, 'in <path> there'],
      ['a path of nobody it knows', () => 'at /opt/x/y, and /z', 'at <path> and <path>'],
      ['one with a space', () => 'no /Users/some one/Library/Application Support/x/y here', 'no <path> here'],
      ['a quoted one with a space', () => "no '/srv/some one/a b' and `/srv/c d` and \"~/e f\" here", 'no <path> and <path> and <path> here'],
      ["one of a person's own", () => 'no ~/x here', 'no <path> here'],
      ['an address', () => 'url: http://127.0.0.1:4/v1/models?a=1', 'url: http:<path>'],
      ['a word with a slash, which is none', () => 'thread/start failed', 'thread/start failed'],
      ['a long one', () => 'x'.repeat(900), 'x'.repeat(500)],
    ])('it is scrubbed of paths: %s', async (_name, line, says) => {
      const b = await bench({ login })
      fake.plan({ turns: { '*': { dies: `${line(b)}\n` } } })
      b.runner.begin()
      await failure(b.exec())
      expect(b.lines).toEqual([`codex said · ${says}`])
    })

    it('so is one it knows that holds a space, by either name of its folder', async () => {
      const b = await bench({ login })
      b.runner.begin()
      for (const name of ['a b', 'c d']) {
        const run = another(b, name)
        fake.plan({ turns: { '*': { dies: `in ${name === 'a b' ? run.root : run.root.replace(/^\/private/, '')} there\n` } } })
        await failure(b.exec({ run }))
      }
      expect(b.lines).toEqual(Array(2).fill('codex said · in <path> there'))
    })

    it.each<[string, string]>([
      ['an address of a person', 'mail fake@example.invalid'], ['a token', `sk-${'a'.repeat(20)}`], ['the user', `by ${userInfo().username} now`], ['the host', `on ${hostname()} now`],
    ])('it is not told where it holds %s, and that is', async (_name, line) => {
      const b = await bench({ login, turn: { dies: `${line}\n` } })
      b.runner.begin()
      await failure(b.exec())
      expect(b.lines).toEqual(['codex said what cannot be shown'])
    })

    it.each<[string, FakeTurn, string?]>([
      ['it said nothing', { dies: '' }], ['it said no word', { dies: '\n \n' }], ['it ended with 0', { rollout: 'none', says: 'x\n' }],
      ['it is told as a limit', { rollout: 'none', says: 'x\n', limit: true, exit: 1 }, 'account_limited'],
    ])('nothing is told where %s', async (_name, turn, failure_class = 'network') => {
      const b = await bench({ login, turn })
      b.runner.begin()
      expect(await failure(b.exec())).toMatchObject({ failure_class })
      expect(b.lines).toEqual([])
    })
  })
})

describe('what an error that is not known said', () => {
  describe.each(SIDES)('with %s', (_, login) => {
    it.each<[string, FakeTurn, string]>([
      ['its words, and none of stderr', { failed: 'quince marmalade', says: 'x\n', exit: 1 }, 'codex said · quince marmalade'],
      ['all its lines', { failed: 'quince\n  marmalade\n', exit: 1 }, 'codex said · quince marmalade'],
      ['no path in them', { failed: 'no /opt/x/y, nor ~/z here', exit: 1 }, 'codex said · no <path> nor <path> here'],
      ['500 characters of a long one', { failed: 'x'.repeat(900), exit: 1 }, `codex said · ${'x'.repeat(500)}`],
      ['no address of a person', { failed: 'mail fake@example.invalid', exit: 1 }, 'codex said what cannot be shown'],
      ['no token', { failed: `sk-${'a'.repeat(20)}`, exit: 1 }, 'codex said what cannot be shown'],
      ['nothing of the user', { failed: `by ${userInfo().username} now`, exit: 1 }, 'codex said what cannot be shown'],
      ['nothing of the host', { failed: `on ${hostname()} now`, exit: 1 }, 'codex said what cannot be shown'],
    ])('is told to the person, and is in nothing it stops with: %s', async (_name, turn, line) => {
      const b = await bench({ login, turn })
      b.runner.begin()
      const stop = await failure(b.exec())
      expect(stop).toMatchObject({ name: 'Stop', exit: 3, failure_class: 'unknown_error', message: 'Codex ended in an error that is not known' })
      expect(b.lines).toEqual([line])
      expect(JSON.stringify(stop)).not.toMatch(/quince|marmalade|fake@|xxxx|aaaa/)
    })

    it('is told for an outage too, which stops as one', async () => {
      const b = await bench({ login, turn: { failed: 'workspace routing discovery timed out', exit: 1 } })
      b.runner.begin()
      const stop = await failure(b.exec())
      expect(stop).toMatchObject({ name: 'Stop', exit: 3, failure_class: 'offline', message: 'Codex could not reach its service' })
      expect(b.lines).toEqual(['codex said · workspace routing discovery timed out'])
    })

    it('has no path the runner knows, though that holds a space', async () => {
      const b = await bench({ login })
      const run = another(b, 'a b')
      fake.plan({ turns: { '*': { failed: `in ${run.root} and ${b.home.dir.replace(/^\/private/, '')} there`, exit: 1 } } })
      b.runner.begin()
      await failure(b.exec({ run }))
      expect(b.lines).toEqual(['codex said · in <path> and <path> there'])
    })

    it('is the last line of stderr where its turn has no end: a run with no word of its own', async () => {
      const b = await bench({ login, turn: { says: 'one\ntwo\n', hang: true } })
      b.runner.begin()
      const stop = failure(b.exec())
      const pid = await gate.at('codex')
      process.kill(pid, 'SIGKILL')
      expect(await stop).toMatchObject({ exit: 3, failure_class: 'unknown_error' })
      expect(b.lines).toEqual(['codex said · two'])
    })
  })
})

describe('the token of a run with a login, on a stub that takes one', () => {
  const SOURCE = { name: 'Stop', exit: 6, failure_class: 'login source', message: 'its requests were not shown to have the token of the login' }
  beforeEach(() => {
    rmSync(auth)
    dummyLogin(auth)
  })

  /** A bench on a stub that takes its login, which each run of the fake brings. */
  async function onStub(turn: FakeTurn = {}, o: StubOptions = {}, at: { base?: string } = {}) {
    const stub = await liveStub({ refresh: 'ok', ...o })
    const b = await bench({ stub: { ...stub.stub, ...at } })
    const plan = (more: FakeTurn): void => fake.plan({ asks: true, turns: { '*': more } })
    plan(turn)
    b.runner.begin()
    return { ...b, stub, plan }
  }

  it('goes on where each request has what is in its file, in both turns', async () => {
    const b = await onStub()
    const { thread } = await b.exec()
    expect(await b.exec({ turn: 2, thread })).toMatchObject({ status: 'ok', thread })
    expect(b.stub.tokens).toEqual({ given: [], asked: Array(2).fill({ sha256: accessSha(auth), given: 0, model: true, taken: true }) })
    b.runner.end()
  })

  it('goes on where it was refreshed, and then with what that gave, whatever was there before', async () => {
    const b = await onStub({ refreshes: 'saved' }, { needsToken: true })
    const was = accessSha(auth)
    expect(await b.exec()).toMatchObject({ status: 'ok' })
    expect(accessSha(auth)).not.toBe(was)
    b.plan({})
    expect(await b.exec({ run: another(b, 'second') })).toMatchObject({ status: 'ok' })
    b.plan({ refreshes: 'saved' })
    expect(await b.exec({ run: another(b, 'third') })).toMatchObject({ status: 'ok' })
    expect(b.stub.tokens.asked.map(({ sha256 }) => sha256)).toEqual([b.stub.tokens.given[0], b.stub.tokens.given[0], b.stub.tokens.given[1]])
    expect(b.stub.tokens.given[1]).toBe(accessSha(auth))
  })

  it.each<[string, FakeTurn]>([
    ['another token', { token: 'another' }],
    ['none', { token: '' }],
    ['what a refresh gave, which is not in the file', { refreshes: 'kept' }],
    ['what the file had, where it has another now that the stub gave nobody', { refreshed: true }],
    ['nothing: it is whole, and the stub was not asked', { silent: true }],
  ])('stops the pass by its own word where a request has %s', async (_, turn) => {
    const b = await onStub(turn)
    const stop = await failure(b.exec())
    expect(stop).toMatchObject(SOURCE)
    expect(stop.cause).toMatchObject({ answer: 'Done.' })
    expect([fake.starts().length, b.taken(), b.run.held, b.runner.left(), b.record()]).toEqual([1, 'line\n', false, null, null])
    b.runner.end()
    // The home is nobody else's: it is opened again.
    expect(b.reopen(auth)).toEqual(b.home)
  })

  it('so it does in turn 2, and whatever the runs before it had', async () => {
    const b = await onStub()
    const { thread } = await b.exec()
    b.plan({ token: 'another' })
    expect(await failure(b.exec({ turn: 2, thread }))).toMatchObject(SOURCE)
    b.plan({})
    expect(await b.exec({ run: another(b, 'second') })).toMatchObject({ status: 'ok' })
  })

  it('so it does where the stub was told of another token', async () => {
    const b = await onStub({}, { script: () => {
      stubs[0]!.tokens.asked.at(-1)!.sha256 = accessSha(other)
      return { text: 'end' }
    } })
    const other = join(dir, 'other.json')
    dummyLogin(other)
    writeFileSync(other, readFileSync(other, 'utf8').replace(/"access_token": "/, '$&x'))
    expect(accessSha(other), 'another file, another hash').not.toBe(accessSha(auth))
    expect(await failure(b.exec())).toMatchObject(SOURCE)
  })

  it('so it does where the stub cannot be asked: what it cannot say is not shown', async () => {
    const b = await onStub({}, {}, { base: 'http://127.0.0.1:9' })
    expect(await failure(b.exec())).toMatchObject(SOURCE)
  })

  it.each<[string, FakeTurn, object]>([
    ['the network', { network: true, token: 'another' }, { exit: 5, failure_class: 'network' }],
    ['a home that is foreign', { plants: [{ in: 'home', path: 'plugins/x' }], token: 'another' }, { exit: 6, failure_class: 'foreign_home' }],
    ['a link that is replaced', { login: 'replaced', token: 'another' }, { exit: 6, failure_class: 'link_replaced' }],
  ])('is told after %s', async (_, turn, what) => {
    expect(await failure((await onStub(turn)).exec())).toMatchObject(what)
  })

  it('stops the pass before a new .auth-*, which alone pauses it, and that is told beside it', async () => {
    const b = await onStub({ temp: '.auth-x', token: 'another' })
    expect(await failure(b.exec())).toMatchObject(SOURCE)
    expect(b.lines).toEqual(['a new .auth-* is beside the login'])
  })

  it.each<[string, FakeTurn]>([
    ['an account limit', { limit: true }], ['a rejected login', { rejected: true }], ['a reroute', { reroute: 'gpt-6.2-lite' }], ['another sandbox', { profile: ':workspace' }],
    ['what it was not given', { missing: 'dial' }], ['an exit', { exit: 7 }], ['an error', { failed: 'stream closed', exit: 1 }],
  ])('is told before %s, which is what another login came to', async (_, turn) => {
    expect(await failure((await onStub({ ...turn, token: 'another' })).exec())).toMatchObject(SOURCE)
  })

  it.each<[string, FakeTurn, string]>([
    ['an error', { failed: 'stream closed', exit: 1 }, 'unknown_error'], ['an account limit', { limit: true }, 'account_limited'], ['a rejected login', { rejected: true }, 'login_rejected'],
  ])('is no word of a run that asked for nothing, as it ended before: %s', async (_, turn, failure_class) => {
    expect(await failure((await onStub({ ...turn, silent: true })).exec())).toMatchObject({ failure_class })
  })

  it('is asked of no run that is left past its time: that one has not ended', async () => {
    const b = await onStub({ hang: true, token: 'another' })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const run = failure(b.exec({ timeoutMs: 1_000_000 }))
    await gate.at('codex')
    vi.advanceTimersByTime(1_000_000)
    expect(await run).toMatchObject({ exit: 6, failure_class: 'timeout', reason: 'time' })
  })

  /** A stub that counts who asks it, and answers nobody. */
  async function counted(oauth: boolean): Promise<{ stub: Stub; asked: string[]; close(): void }> {
    const asked: string[] = []
    const server = createServer((req, res) => {
      asked.push(`${req.method} ${req.url}`)
      res.writeHead(404).end('{}')
    })
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    return { stub: { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, oauth }, asked, close: () => { server.close() } }
  }

  it.each<[string, boolean, boolean, string[]]>([
    ['nothing of a stub that takes no login, and is brought none', true, false, []],
    ['a stub that takes one, of a pass with a login', true, true, ['GET /tokens']],
    // It was told nothing before the run, so nothing after it.
    ['a stub, of a pass with no login', false, false, ['GET /tokens', 'POST /v1/responses']],
    ['a stub that takes one, of a pass with no login', false, true, ['GET /tokens', 'POST /v1/responses']],
  ])('asks %s', async (_, login, oauth, asked) => {
    const server = await counted(oauth)
    try {
      const b = await bench({ login, stub: server.stub })
      b.runner.begin()
      await b.exec().catch(() => {})
      expect(server.asked).toEqual(asked)
    } finally {
      server.close()
    }
  })

  it("where there is no stub, as in a person's pass, nobody is asked and the login is not opened: it sees nothing there", async () => {
    const b = await bench({ stub: null })
    fake.plan({ asks: true, turns: { '*': { token: 'another' } } })
    b.runner.begin()
    // It can be saved, and not read.
    chmodSync(auth, 0o200)
    expect(await b.exec()).toMatchObject({ status: 'ok' })
    b.runner.end()
  })
})

describe('a pass with no login, which brings no token', () => {
  const SOURCE = { name: 'Stop', exit: 6, failure_class: 'login source', message: 'its requests were not shown to bring no token' }

  /** A bench on a stub of its own. */
  async function onStub(turn: FakeTurn = {}, o: StubOptions = {}, at: { base?: string } = {}) {
    const stub = await liveStub(o)
    const b = await bench({ login: false, stub: { ...stub.stub, ...at }, turn })
    b.runner.begin()
    return { ...b, stub }
  }

  it('goes on where each request has none, in both turns', async () => {
    const b = await onStub()
    const { thread } = await b.exec()
    expect(await b.exec({ turn: 2, thread: thread! })).toMatchObject({ status: 'ok', thread })
    expect(b.stub.tokens).toEqual({ given: [], asked: Array(2).fill({ sha256: null, given: 0, model: true, taken: true }) })
    b.runner.end()
  })

  it.each<[string, FakeTurn, StubOptions?]>([
    ['a request has one', { token: 'of somebody' }],
    ['a request has one, of a stub that takes one', { token: 'of somebody' }, { refresh: 'ok' }],
    ['it is whole, and the stub was not asked', { silent: true }],
  ])('stops the pass by its own word where %s', async (_, turn, o) => {
    const b = await onStub(turn, o)
    const stop = await failure(b.exec())
    expect(stop).toMatchObject(SOURCE)
    expect(stop.cause).toMatchObject({ answer: 'Done.' })
    expect([fake.starts().length, b.taken(), b.run.held, b.runner.left()]).toEqual([1, 'line\n', false, null])
    // Nothing here is a login's: its file is not looked at, and the home is nobody else's.
    b.runner.end()
    expect(b.reopen(null)).toEqual(b.home)
  })

  it('so it does where what is none of the model\'s has one', async () => {
    const b = await onStub({}, { script: () => {
      stubs[0]!.tokens.asked.push({ sha256: 'of somebody', given: 0, model: false, taken: false })
      return { text: 'end' }
    } })
    expect(await failure(b.exec())).toMatchObject(SOURCE)
  })

  it('so it does where the stub cannot be asked: what it cannot say is not shown', async () => {
    expect(await failure((await onStub({}, {}, { base: STUB.base })).exec())).toMatchObject(SOURCE)
  })

  it.each<[string, FakeTurn, object]>([
    ['the network', { network: true, token: 'of somebody' }, { exit: 5, failure_class: 'network' }],
    ['a home that is foreign', { plants: [{ in: 'home', path: 'plugins/x' }], token: 'of somebody' }, { exit: 6, failure_class: 'foreign_home' }],
    ['a login that came', { plants: [{ in: 'home', path: 'auth.json' }], token: 'of somebody' }, { exit: 6, failure_class: 'link_replaced' }],
  ])('is told after %s', async (_, turn, what) => {
    expect(await failure((await onStub(turn)).exec())).toMatchObject(what)
  })

  it.each<[string, FakeTurn]>([['an account limit', { limit: true }], ['another sandbox', { profile: ':workspace' }], ['what it was not given', { missing: 'dial' }], ['an exit', { exit: 7 }]])(
    'is told before %s', async (_, turn) => {
      expect(await failure((await onStub({ ...turn, token: 'of somebody' })).exec())).toMatchObject(SOURCE)
    })

  it.each<[string, FakeTurn, string]>([
    ['an error', { failed: 'stream closed', exit: 1 }, 'unknown_error'], ['an account limit', { limit: true }, 'account_limited'],
  ])('is no word of a run that asked for nothing, as it ended before: %s', async (_, turn, failure_class) => {
    expect(await failure((await onStub({ ...turn, silent: true })).exec())).toMatchObject({ failure_class })
  })

  it('is asked of a run that was cut too', async () => {
    const b = await onStub({ hang: true, token: 'of somebody' })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const stop = failure(b.exec({ timeoutMs: 1_000 }))
    await gate.at('codex')
    vi.advanceTimersByTime(1_000)
    expect(await stop).toMatchObject(SOURCE)
  })
})

describe('no signal reaches a run with a login', () => {
  /** What a stop may never do, whatever it is: no signal to the run or to what is left of it, and none sent at all. */
  async function unharmed(names: string[]): Promise<void> {
    for (const name of names) expect(await gate.answers(name), name).toBe(true)
    expect([fake.said('signals'), sent(), seen.swept]).toEqual(['', [], []])
  }

  it.each([['a run', {}, {}] as [string, FakeTurn, object], ...ENDS, ...LOGIN_ENDS])(
    'left alone after %s: the host it left, with all that works in its root, gets none', async (_, turn) => {
      const { killAgents } = await import('./lib/agents.js')
      const b = await bench({ turn: { ...turn, host: 'stays', commands: ['zsh'] } })
      b.runner.begin()
      await b.exec().catch(() => {})
      expect(fake.starts()).toHaveLength(1)
      killAgents()
      try { b.runner.end() } catch { /* A fault is told again. */ }
      await unharmed(['codex-code-mode-host', 'zsh'])
    })

  it('the control: with no Codex left, what a run left in its root is ended with it, and nothing of any other', async () => {
    const b = await bench({ turn: { commands: ['zsh'] } })
    b.runner.begin()
    const other = spawn(fake.file, ['beside', 'other', 'stays'], { cwd: dir, stdio: ['pipe', 'pipe', 'ignore'] })
    await gate.at('other')
    const run = b.exec()
    const command = await gate.at('zsh')
    expect(await run).toMatchObject({ status: 'ok' })
    gone(command)
    expect([seen.swept, await gate.answers('other'), alive(other.pid!)]).toEqual([[b.root], true, true])
  })

  it('waits for its host to end, a moment after it, and then ends what it left', async () => {
    const b = await bench({ turn: { host: 'slow', commands: ['zsh'] } })
    b.runner.begin()
    const waited = new Promise<number>((done) => { seen.onWait = done })
    const run = b.exec()
    const host = await gate.at('codex-code-mode-host dropped')
    expect(await Promise.race([waited, run])).toBe(host)
    expect([alive(host), seen.swept, await gate.answers('zsh')]).toEqual([true, [], true])
    const command = await gate.at('zsh')
    gate.open('codex-code-mode-host dropped')
    expect(await run).toMatchObject({ status: 'ok' })
    gone(command)
    expect([seen.swept, fake.said('signals'), b.lines]).toEqual([[b.root], '', []])
  })

  it('a sweep that fails is told, after what the pass must stop for', async () => {
    const b = await bench()
    b.runner.begin()
    seen.sweepFails = true
    expect(await failure(b.exec())).toMatchObject(UNSWEPT)
    expect([b.record(), b.run.held]).toEqual([null, false])
    expect(b.lines, 'its error has it').toEqual([])
    fake.plan({ turns: { '*': { network: true } } })
    expect(await failure(b.exec({ run: another(b, 'second') }))).toMatchObject({ exit: 5, failure_class: 'network' })
    expect(b.lines).toEqual([STAYS])
    expect(seen.swept).toHaveLength(2)
  })

  it.each([...ENDS, ...LOGIN_ENDS].filter(([, , { exit }]) => exit !== undefined))('what stays is told, whatever the pass stops for: after %s', async (_, turn, what) => {
    const b = await bench({ turn: { ...turn, host: 'stays' } })
    b.runner.begin()
    const { exit, failure_class, reason } = await failure(b.exec())
    expect({ exit, failure_class, reason }).toEqual({ exit: undefined, reason: undefined, ...what })
    expect(b.lines.filter((line) => line === STAYS)).toEqual([STAYS])
  })

  it.each(['a host stays', 'the sweep fails'])('a run that was not given all it must is given as it is, though %s: no check runs on it, and no other case', async (how) => {
    if (how === 'the sweep fails') seen.sweepFails = true
    const b = await bench({ turn: { missing: 'dial', ...how === 'a host stays' && { host: 'stays' } } })
    b.runner.begin()
    expect(await b.exec()).toMatchObject({ status: 'unlisted', fault: { class: 'unlisted', what: 'dial cut' } })
    expect(b.lines).toEqual([STAYS])
  })

  it('left alone past its time: no signal, its root, home, link and output files stay, the mark names it', async () => {
    const { killAgents } = await import('./lib/agents.js')
    const b = await bench({ turn: { hang: true, host: 'stays', commands: ['zsh', 'npm'] } })
    const login = inode(auth)
    b.runner.begin()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const now = vi.spyOn(Date, 'now')
    const stop = failure(b.exec({ timeoutMs: 1_260_000 }))
    const pid = await gate.at('codex')
    const commands = [await gate.at('zsh'), await gate.at('npm')]
    vi.advanceTimersByTime(1_259_999)
    expect(b.runner.left()).toBeNull()
    const started = now.mock.results[0]!.value as number
    now.mockReturnValue(started + 1_260_400)
    vi.advanceTimersByTime(1)
    expect(await stop).toMatchObject({ name: 'Stop', exit: 6, failure_class: 'timeout', reason: 'time', message: 'codex ran past 1260 s' })
    const left = b.runner.left()!
    expect({ ...left, commands: [...left.commands].sort() }).toEqual({ pid, ranS: 1260, commands: [...commands].sort(), root: b.root })
    expect(b.leftLines(left)).toEqual([`Codex still runs · pid ${pid} · 1260 s`,
      `To stop it, end its command: kill ${left.commands.join(' ')}. Never Codex itself: a signal there can end the login.`])
    b.runner.end()
    killAgents()
    expect(b.runner.interrupted()).toEqual(left)
    expect(vi.getTimerCount()).toBe(0)
    await unharmed(['codex', 'codex-code-mode-host', 'zsh', 'npm'])
    expect([b.run.held, isLink(b), inode(auth), readFileSync(auth, 'utf8')]).toEqual([true, true, login, LOGIN])
    expect(b.record()).toEqual({ pid, start: psOf(pid)!.start, root: b.root })
    for (const name of ['turn-1.jsonl', 'turn-1.err', 'repo', 'bin/harness']) expect(existsSync(join(b.root, name)), name).toBe(true)

    // Nothing more is started while it lives, nor after: the pass is over.
    expect(await failure(b.exec({ run: another(b, 'second') }))).toMatchObject({ exit: 6, failure_class: 'timeout' })
    for (const name of ['zsh', 'npm', 'codex-code-mode-host', 'codex']) gate.open(name)
    gone(pid)
    expect(await failure(b.exec({ run: another(b, 'third') }))).toMatchObject({ exit: 6, failure_class: 'timeout' })
    b.runner.end()
    expect([ended().sort(), fake.said('signals'), seen.swept, isLink(b)]).toEqual([['codex', 'codex-code-mode-host', 'npm', 'zsh'], '', [], true])
    expect(b.record(), 'the next pass clears what it left').toMatchObject({ pid })
    expect(fake.starts()).toHaveLength(1)
  })

  it('a run left alone is looked at no more', async () => {
    const b = await bench({ turn: { hang: true } })
    b.runner.begin()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    const stop = failure(b.exec({ timeoutMs: 3_000 }))
    await gate.at('codex')
    vi.advanceTimersByTime(3_000)
    await stop
    const looks = fake.said('looks').length
    vi.advanceTimersByTime(60_000)
    expect([fake.said('looks').length, vi.getTimerCount()]).toEqual([looks, 0])
  })

  it('has no bound of its own at 0', async () => {
    const b = await bench({ turn: { hang: true } })
    b.runner.begin()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const run = b.exec({ timeoutMs: 0 })
    await gate.at('codex')
    vi.advanceTimersByTime(86_400_000)
    expect(b.runner.left()).toBeNull()
    gate.open('codex')
    expect(await run).toMatchObject({ status: 'ok' })
  })

  it('a cap that stops the next exec signals nothing, then or at the end of the pass', async () => {
    const { killAgents } = await import('./lib/agents.js')
    const b = await bench({ turn: { host: 'stays', commands: ['zsh'] } })
    const line: ExecLine = { kind: 'case', case: 'x', rep: 0, turn: 1, condition: 'crowd', at: '2026-11-30T10:00:00.000Z' }
    const ledger = new Ledger(() => [b.taken()], 1, (text) => appendFileSync(b.ledger, text))
    b.runner.begin()
    expect(await failure(b.exec({ take: () => ledger.take(line) }))).toMatchObject(UNSWEPT)
    const host = await gate.at('codex-code-mode-host')
    // The exec cap: the host left is told of first, and once it is gone the cap is.
    expect(await failure(b.exec({ turn: 2, take: () => ledger.take(line) }))).toMatchObject({ failure_class: 'other_codex' })
    await unharmed(['codex-code-mode-host', 'zsh'])
    gate.open('codex-code-mode-host')
    gone(host)
    await expect(b.exec({ turn: 2, take: () => ledger.take(line) })).rejects.toThrow('exec cap')
    // The spend cap is asked before an exec, so all the runner does is end.
    b.runner.end()
    killAgents()
    await unharmed(['zsh'])
    expect([fake.starts().length, usedExecs([readFileSync(b.ledger, 'utf8')]), b.record(), b.run.held]).toEqual([1, 1, null, false])
  })

  it('is kept from nobody while its end is waited for: a signal then leaves the home, the link and its root as they are', async () => {
    const { killAgents } = await import('./lib/agents.js')
    const b = await bench({ turn: { host: 'slow', commands: ['zsh'] } })
    b.runner.begin()
    const waited = new Promise<number>((done) => { seen.onWait = done })
    const run = b.exec()
    // Asked how it ended at the end of the test.
    run.catch(() => {})
    const host = await gate.at('codex-code-mode-host dropped')
    expect([await waited, ended()]).toEqual([host, ['codex']])
    const left = b.runner.interrupted()
    expect(left).toMatchObject({ pid: b.record()!.pid, root: b.root, commands: [] })
    // An end in the handler, and the exit handlers.
    const before = [tree(b.home.dir), tree(dirname(auth))]
    b.runner.end()
    killAgents()
    expect([[tree(b.home.dir), tree(dirname(auth))], b.run.held, isLink(b)]).toEqual([before, true, true])
    expect(await failure(b.exec({ run: another(b, 'second') }))).toMatchObject({ exit: 6, failure_class: 'timeout' })
    await unharmed(['zsh'])
    gate.open('codex-code-mode-host dropped')
    expect(await run).toMatchObject({ status: 'ok' })
    expect([b.runner.interrupted(), b.run.held, b.record()]).toEqual([null, false, null])
    b.runner.end()
    expect(isLink(b)).toBe(false)
  })

  it('one whose end was due when its time was up has ended, and is not left', async () => {
    const b = await bench({ turn: { hang: true } })
    b.runner.begin()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const run = b.exec({ timeoutMs: 1_000_000 })
    const pid = await gate.at('codex')
    // As a look that takes its time: the loop does not turn until it has ended.
    gate.open('codex')
    gone(pid)
    vi.advanceTimersByTime(1_000_000)
    expect(await run).toMatchObject({ status: 'ok' })
    expect([b.runner.left(), b.record(), b.run.held]).toEqual([null, null, false])
  })

  describe('one that was started when what started it threw', () => {
    it.each<[string, (pid: number) => number, boolean?]>([['is there by the list', (pid) => pid], ['may be there, as the list cannot be read', () => process.pid, true]])(
      'is not lost, as it %s: nothing is taken back, and nothing else starts', async (_, named, broken = false) => {
        let began = false
        const b = await bench({ turn: { hang: true }, more: () => { if (broken && began) throw new Error('no list'); return [] } })
        b.runner.begin()
        seen.atStart = () => { began = true }
        seen.startThrows = new Error(`EIO: close ${dir}`)
        const stop = failure(b.exec())
        const pid = await gate.at('codex')
        expect(await stop).toMatchObject({ name: 'Stop', exit: 6, failure_class: 'error', message: `Codex may run · pid ${named(pid)}` })
        expect([b.run.held, b.record(), b.runner.interrupted()?.pid, b.runner.left()?.pid]).toEqual([true, { pid: process.pid, start: '', root: b.root }, named(pid), named(pid)])
        const before = tree(b.home.dir)
        b.runner.end()
        expect([tree(b.home.dir), isLink(b)]).toEqual([before, true])
        seen.startThrows = null
        expect(await failure(b.exec({ run: another(b, 'second') }))).toMatchObject({ exit: 6, failure_class: 'timeout' })
        expect(fake.starts()).toHaveLength(1)
        await unharmed(['codex'])
        // The next pass finds it.
        began = false
        b.setOwner(null)
        expect(() => b.make().begin()).toThrow(expect.objectContaining({ exit: 6, message: `Codex still runs · pid ${pid}` }))
      })
  })

  it('one that goes on when what watches it threw is left as it is, and nothing else starts', async () => {
    const others = [proc(79, 'codex')]
    let began = false
    seen.atStart = () => { began = true }
    const b = await bench({ turn: { hang: true }, more: () => began ? others : [] })
    const runner = new b.CodexRunner({ home: b.home, stub: null, ignored: [], out: () => { throw new Error('EPIPE') } })
    runner.begin()
    const run = b.exec({}, runner)
    await expect(run).rejects.toThrow('EPIPE')
    const pid = await gate.at('codex')
    others.length = 0
    expect([runner.interrupted()?.pid, b.run.held]).toEqual([pid, true])
    runner.end()
    expect(isLink(b)).toBe(true)
    expect(await failure(b.exec({ run: another(b, 'second') }, runner))).toMatchObject({ exit: 6, failure_class: 'timeout', message: `Codex still runs · pid ${pid}` })
    expect(fake.starts()).toHaveLength(1)
    await unharmed(['codex'])
  })

  it("interrupted() gives its pid, seconds and commands, for a signal's handler: at once, and it goes on", async () => {
    const b = await bench({ turn: { hang: true, commands: ['zsh'] } })
    expect(b.runner.interrupted()).toBeNull()
    b.runner.begin()
    const now = vi.spyOn(Date, 'now')
    const run = b.exec()
    const pid = await gate.at('codex')
    now.mockReturnValue((now.mock.results[0]!.value as number) + 61_400)
    const command = await gate.at('zsh')
    expect(b.runner.interrupted()).toEqual({ pid, ranS: 61, commands: [command], root: b.root })
    expect(b.leftLines(b.runner.interrupted()!)).toEqual([`Codex still runs · pid ${pid} · 61 s`,
      `To stop it, end its command: kill ${command}. Never Codex itself: a signal there can end the login.`])
    // An end in the handler, and the exit handlers, find it alive.
    b.runner.end()
    expect([isLink(b), b.record()?.pid, b.run.held, b.runner.left()]).toEqual([true, pid, true, null])
    await unharmed(['codex', 'zsh'])
    gate.open('codex')
    expect(await run).toMatchObject({ status: 'ok' })
    expect(b.runner.interrupted()).toBeNull()
    b.runner.end()
    expect(isLink(b)).toBe(false)
  })

  it('interrupted() answers when the list cannot be read, and on a stub there is nothing to leave', async () => {
    let broken = false
    const b = await bench({ turn: { hang: true, commands: ['zsh'] }, more: () => { if (broken) throw new Error('no list'); return [] } })
    b.runner.begin()
    const run = b.exec()
    const pid = await gate.at('codex')
    broken = true
    expect(b.runner.interrupted()).toMatchObject({ pid, commands: [], root: b.root })
    broken = false
    gate.open('codex')
    await run
    const stub = await bench({ login: false })
    stub.runner.begin()
    const cut = stub.exec()
    await gate.at('codex')
    expect([stub.runner.interrupted(), stub.runner.left(), stub.run.held]).toEqual([null, null, false])
    gate.open('codex')
    await cut
  })

  it('leftLines says what may be ended, word for word', async () => {
    const { leftLines } = await bench()
    expect(leftLines({ pid: 12, ranS: 7, commands: [], root: '/r' })).toEqual(['Codex still runs · pid 12 · 7 s',
      'It runs no command now: wait for it. Never end Codex itself: a signal there can end the login.'])
    expect(leftLines({ pid: 12, ranS: 7, commands: [30, 31], root: '/r' })).toEqual(['Codex still runs · pid 12 · 7 s',
      'To stop it, end its command: kill 30 31. Never Codex itself: a signal there can end the login.'])
  })
})

/** Goes on once the runner has looked at the list so often. Asked again and again: macOS does not tell of what is written as a
 *  watch begins. */
function looked(times: number): Promise<void> {
  return vi.waitFor(() => expect(fake.said('looks').length).toBeGreaterThanOrEqual(times), { timeout: 20_000, interval: 20 })
}

/** A runner in a process of its own, with the runner's handlers: what it does when a signal reaches it. */
const RUNNER = `
import { spawn } from 'node:child_process'
import { appendFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
const o = JSON.parse(readFileSync(process.argv[2], 'utf8'))
const [{ CodexRunner, leftLines }, { pinCodex }, { openHome, ownerOf }, { killAgents }, { Ledger }] =
  await Promise.all(['codexExec', 'codex', 'codexHome', 'agents', 'codexLedger'].map((name) => import(o.lib + name + '.ts')))
const say = (line) => appendFileSync(o.log, line + '\\n')
const execs = () => { try { return [readFileSync(o.ledger, 'utf8')] } catch { return [] } }
const ledger = new Ledger(execs, o.cap, (line) => appendFileSync(o.ledger, line))
pinCodex()
const run = { ...o.run, held: false }
const home = openHome(o.home, o.auth)
const runner = new CodexRunner({ home, stub: null, ignored: [], out: say })
process.on('exit', (code) => {
  killAgents()
  if (!run.held) rmSync(run.root, { recursive: true, force: true })
  say('exit ' + code)
})
const stop = (signal) => {
  const left = runner.interrupted()
  if (left) for (const line of leftLines(left)) say(line)
  runner.end()
  process.exit(6)
}
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => { say(signal); stop(signal) })
// Its time is up, or it exits, when the test says so.
const clock = globalThis.setTimeout
let up = () => process.exit(1)
globalThis.setTimeout = (call, ms, ...more) => {
  if (ms !== o.timeoutMs) return clock(call, ms, ...more)
  up = call
  return undefined
}
process.on('SIGUSR2', () => up())
// What is not in a session of its own gets what its terminal sends.
if (o.beside) spawn(o.beside, ['beside', 'neighbour', 'stays'], { cwd: o.run.place.home, stdio: ['pipe', 'pipe', 'ignore'] })
try {
  runner.begin()
  writeFileSync(o.pid, process.pid + ' ' + ownerOf(home).start)
  const done = await runner.exec({ run, prompt: 'Do it', turn: 1, thread: null, timeoutMs: o.timeoutMs,
    take: () => ledger.take({ kind: 'case', case: 'x', rep: 0, turn: 1, condition: 'crowd', at: '' }) })
  say('done ' + done.status)
  // Between two runs, for as long as the test has it there.
  if (o.between) {
    const between = spawn(o.between, ['beside', 'between', 'stays'], { cwd: o.run.place.home, stdio: ['pipe', 'pipe', 'ignore'] })
    await new Promise((done) => between.on('exit', done))
  }
  runner.end()
} catch (error) {
  say([error.name, error.exit, error.failure_class, error.reason, error.message].join(' · '))
  if (runner.left()) for (const line of leftLines(runner.left())) say(line)
  runner.end()
  process.exit(error.exit ?? 1)
}
`

/** Starts that runner on the bench's home, in a terminal of its own or not. */
function startRunner(b: Bench, o: { timeoutMs?: number; cap?: number; pty?: string; between?: true } = {}) {
  const at = (name: string): string => join(dir, name)
  writeFileSync(at('runner.mts'), RUNNER)
  writeFileSync(at('runner.log'), '')
  writeFileSync(at('runner.json'), JSON.stringify({
    lib: `${pathToFileURL(join(import.meta.dirname, 'lib')).href}/`, home: b.home.dir, auth, run: b.run, ledger: at('ledger'), cap: o.cap ?? 5,
    log: at('runner.log'), pid: at('runner.pid'), timeoutMs: o.timeoutMs ?? 0, beside: o.pty ? fake.file : null,
    between: o.between ? fake.file : null,
  }))
  writeFileSync(at('preload.json'), JSON.stringify({ stub: STUB, waitMs: 0, log: fake.log, file: fake.file }))
  mkdirSync(at('runner-home'), { recursive: true })
  const node = ['--import', 'tsx', '--import', pathToFileURL(join(import.meta.dirname, 'testing', 'codexPreload.ts')).href, at('runner.mts'), at('runner.json')]
  const env = { PATH: `${fake.path}:/usr/bin:/bin`, HOME: at('runner-home'), TMPDIR: dir, TERM: 'dumb', CODEX_PRELOAD: at('preload.json') }
  const child = o.pty ? inTerminal(at('keys'), process.execPath, node, { cwd: CLI, env }) : spawn(process.execPath, node, { cwd: CLI, env, stdio: ['ignore', 'pipe', 'pipe'] })
  const keys = o.pty ? openSync(at('keys'), 'r+') : null
  let err = ''
  for (const stream of [child.stdout, child.stderr]) stream!.on('data', (chunk) => { err += chunk })
  const code = once(child, 'exit').then(([exit]) => exit as number | null)
  let open = keys !== null
  const close = (): void => {
    if (open) closeSync(keys!)
    open = false
  }
  const noted = (): string[] => /^(\d*) ?(.*)$/.exec(readFileSync(at('runner.pid'), 'utf8'))!.slice(1)
  const pid = (): number => Number(noted()[0])
  ends.push(() => {
    close()
    child.kill('SIGKILL')
    // In a terminal it is script's child, and no child of this one's: its pid may be another's by now.
    if (o.pty && existsSync(at('runner.pid')) && psOf(pid())?.start === noted()[1]) process.kill(pid(), 'SIGKILL')
  })
  return { code, said: (): string => readFileSync(at('runner.log'), 'utf8') + err, pid, shell: child.pid, type: (key: string): void => { writeSync(keys!, key) }, close }
}

describe("a runner's end leaves its run with a login alone", () => {
  type Runner = ReturnType<typeof startRunner>
  const HUNG: FakeTurn = { hang: true, host: 'stays', commands: ['zsh'] }
  const LEFT = /Codex still runs · pid \d+ · \d+ s\nTo stop it, end its command: kill \d+\. Never Codex itself/

  it.each<[string, { pty?: 'SIGINT' | 'SIGHUP'; timeoutMs?: number }, (r: Runner) => void, (said: string, code: number | null) => void]>([
    ['its time', { timeoutMs: 1_260_000 }, (r) => { process.kill(r.pid(), 'SIGUSR2') }, (said, code) => { expect(said).toMatch(/^Stop · 6 · timeout · time · /); expect(said).toMatch(LEFT); expect(code).toBe(6) }],
    ['Ctrl-C in its terminal', { pty: 'SIGINT' }, (r) => { r.type('\x03') }, (said) => { expect(said).toMatch(/^SIGINT\n/); expect(said).toMatch(LEFT); expect(said).toContain('exit 6') }],
    ['its terminal closed', { pty: 'SIGHUP' }, (r) => { expect(psOf(psOf(r.pid())!.ppid)?.ppid, "script is this test's").toBe(r.shell); process.kill(psOf(r.pid())!.ppid, 'SIGKILL') }, (said) => { expect(said).toMatch(/^SIGHUP\n/); expect(said).toMatch(LEFT); expect(said).toContain('exit 6') }],
    ['SIGINT', {}, (r) => { process.kill(r.pid(), 'SIGINT') }, (said, code) => { expect(said).toMatch(LEFT); expect(code).toBe(6) }],
    ['SIGTERM', {}, (r) => { process.kill(r.pid(), 'SIGTERM') }, (said, code) => { expect(said).toMatch(LEFT); expect(code).toBe(6) }],
    ['SIGHUP', {}, (r) => { process.kill(r.pid(), 'SIGHUP') }, (said, code) => { expect(said).toMatch(LEFT); expect(code).toBe(6) }],
    ['killed outright', {}, (r) => { process.kill(r.pid(), 'SIGKILL') }, (said, code) => { expect(said).toBe(''); expect(code).toBeNull() }],
    ['an exit of its own', {}, (r) => { process.kill(r.pid(), 'SIGUSR2') }, (said, code) => { expect(said).toBe('exit 1\n'); expect(code).toBe(1) }],
  ])('%s', async (_, o, end, says) => {
    const b = await bench({ turn: HUNG })
    const login = [inode(auth), readFileSync(auth, 'utf8')]
    const r = startRunner(b, o)
    const pid = await Promise.race([gate.at('codex'), r.code.then((code) => { throw new Error(`it ended first: ${code} ${r.said()}`) })])
    await Promise.all(['codex-code-mode-host', 'zsh'].map((name) => gate.at(name)))
    const runner = r.pid()
    const neighbour = o.pty ? await gate.at('neighbour') : null
    end(r)
    gone(runner)
    r.close()
    const code = await r.code
    says(r.said(), code)

    // It lives, no signal came, and all of it is where it was.
    for (const name of ['codex', 'codex-code-mode-host', 'zsh']) expect(await gate.answers(name), name).toBe(true)
    if (neighbour) gone(neighbour)
    expect(fake.said('signals'), 'the control: what shares its terminal hears it').toBe(neighbour ? `neighbour ${o.pty}\n` : '')
    expect([inode(auth), readFileSync(auth, 'utf8'), isLink(b)]).toEqual([...login, true])
    for (const name of ['turn-1.jsonl', 'turn-1.err', 'repo', 'bin/harness']) expect(existsSync(join(b.root, name)), name).toBe(true)
    expect(b.record()).toEqual({ pid, start: psOf(pid)!.start, root: b.root })

    // The next pass does not start while it lives, and goes on once it has ended by itself.
    const before = tree(b.home.dir)
    expect(() => b.make().begin()).toThrow(expect.objectContaining({ exit: 6, message: `Codex still runs · pid ${pid}` }))
    expect(tree(b.home.dir)).toEqual(before)
    for (const name of ['zsh', 'codex-code-mode-host', 'codex']) gate.open(name)
    gone(pid)
    expect([ended().includes('codex'), fake.said('signals').includes('codex')]).toEqual([true, false])
    expect(readFileSync(join(b.root, 'turn-1.jsonl'), 'utf8')).toContain('"turn.completed"')
    const next = b.make()
    next.begin()
    expect([b.record(), isLink(b), readdirSync(b.home.dir).sort()]).toEqual([null, true, ['.home-mark', 'auth.json', 'installation_id', 'sessions']])
    next.end()
    expect([existsSync(link(b)), inode(auth), readFileSync(auth, 'utf8')]).toEqual([false, ...login])
  }, 60_000)

  it.each<NodeJS.Signals>(['SIGINT', 'SIGTERM', 'SIGHUP'])("%s while the end of the run is waited for: what stays goes on, its root, the link and the record stay, and the next pass clears them", async (signal) => {
    const b = await bench({ turn: { host: 'slow' } })
    const r = startRunner(b)
    const host = await Promise.race([gate.at('codex-code-mode-host dropped'), r.code.then((code) => { throw new Error(`it ended first: ${code} ${r.said()}`) })])
    // Two before its start, one after, and the one that looks for what is to be waited for.
    await looked(4)
    process.kill(r.pid(), signal)
    expect(await r.code).toBe(6)
    expect(r.said()).toMatch(/Codex still runs · pid \d+ · \d+ s\n/)
    expect([await gate.answers('codex-code-mode-host dropped'), isLink(b), existsSync(b.root), b.record()?.root]).toEqual([true, true, true, b.root])
    expect(fake.said('signals')).toBe('')
    gate.open('codex-code-mode-host dropped')
    gone(host)
    const next = b.make()
    next.begin()
    expect([b.record(), isLink(b)]).toEqual([null, true])
    next.end()
    expect(existsSync(link(b))).toBe(false)
  })

  it('the control: the same runner on a run that ends takes the link, and its root goes', async () => {
    const b = await bench()
    const r = startRunner(b)
    expect([await r.code, r.said()]).toEqual([0, 'done ok\nexit 0\n'])
    expect([existsSync(link(b)), existsSync(b.root), b.record(), readFileSync(auth, 'utf8')]).toEqual([false, false, null, LOGIN])
  })

  it('the exec cap holds after a killed runner', async () => {
    const b = await bench({ turn: HUNG })
    const r = startRunner(b, { cap: 1 })
    const pid = await gate.at('codex')
    process.kill(r.pid(), 'SIGKILL')
    await r.code
    expect(usedExecs([readFileSync(join(dir, 'ledger'), 'utf8')])).toBe(1)
    await Promise.all(['zsh', 'codex-code-mode-host'].map((name) => gate.at(name)))
    for (const name of ['zsh', 'codex-code-mode-host', 'codex']) gate.open(name)
    gone(pid)
    rmSync(join(b.root, 'turn-1.jsonl'))
    rmSync(join(b.root, 'turn-1.err'))
    // Cleared by the pass's begin: staged again, as the pass would.
    const { linkSessions } = await import('./lib/codexHome.js')
    b.runner.begin()
    b.runner.end()
    linkSessions(b.home)
    stageHome(b.home, b.root)
    const again = startRunner(b, { cap: 1 })
    expect(await again.code).toBe(1)
    expect(again.said()).toMatch(/^Error .*· exec cap: no Codex run is left\n/)
    expect(fake.starts()).toHaveLength(1)
  }, 60_000)

  it('one killed right before Codex is known by its pid is told of by the Codex that runs', async () => {
    const others: Proc[] = [proc(91, 'codex')]
    const b = await bench({ more: () => others })
    b.setRecord({ pid: 4_000_000, start: '', root: b.root })
    expect(() => b.runner.begin()).toThrow(expect.objectContaining({ exit: 6, message: 'Codex still runs · pid 91' }))
    others.length = 0
    b.runner.begin()
    expect(b.record()).toBeNull()
  })
})

describe('a run on a stub', () => {
  it('is in the mark while it goes on, by its folder: who it is, is told to nobody', async () => {
    const b = await bench({ login: false, turn: { hang: true } })
    b.runner.begin()
    const run = b.exec()
    await gate.at('codex')
    expect(b.record()).toEqual({ pid: process.pid, start: psOf(process.pid)!.start, root: b.root, stub: true })
    gate.open('codex')
    expect(await run).toMatchObject({ status: 'ok' })
    expect(b.record()).toBeNull()
  })

  it('is in it no more where the door did not start it', async () => {
    const b = await bench({ login: false })
    b.runner.begin()
    expect(await failure(b.exec({ take: () => mkdirSync(join(dir, '.git')) }))).toMatchObject({ name: 'Stop', exit: 2, failure_class: 'error' })
    expect([b.record(), fake.starts()]).toEqual([null, []])
  })

  it.each(['clears', 'does not clear'])("a runner's exit, which cut it, takes it out of the mark, and %s the home", async (how) => {
    const { killAgents } = await import('./lib/agents.js')
    const b = await bench({ login: false, turn: { hang: true } })
    b.runner.begin()
    const stop = failure(b.exec())
    await gate.at('codex')
    // As the runner's exit handler does, where no promise comes back.
    killAgents()
    b.runner.end(how === 'clears')
    expect([b.record(), b.owner(), existsSync(join(b.home.dir, 'config.toml'))]).toEqual([null, null, how !== 'clears'])
    await stop
  })

  const NO_MARK = { name: 'Stop', exit: 6, failure_class: 'home_changed', message: 'the mark in the home cannot be written' }

  it('does not start where the mark cannot be written', async () => {
    const b = await bench({ login: false })
    b.runner.begin()
    expect(await failure(b.exec({ take: () => chmodSync(b.home.dir, 0o500) }))).toMatchObject(NO_MARK)
    expect(fake.starts()).toEqual([])
  })

  it('ends the pass where it cannot be taken out of the mark', async () => {
    const b = await bench({ login: false, turn: { hang: true } })
    b.runner.begin()
    const stop = failure(b.exec())
    await gate.at('codex')
    chmodSync(b.home.dir, 0o500)
    gate.open('codex')
    expect(await stop).toMatchObject({ ...NO_MARK, cause: { status: 'ok' } })
  })

  it('is cut past its time, with all it started', async () => {
    const b = await bench({ login: false, turn: { hang: true, host: 'stays', commands: ['zsh'] } })
    b.runner.begin()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const stop = failure(b.exec({ timeoutMs: 90_000 }))
    const pids = await Promise.all(['codex', 'codex-code-mode-host', 'zsh'].map((name) => gate.at(name)))
    vi.advanceTimersByTime(89_999)
    expect(fake.said('signals')).toBe('')
    vi.advanceTimersByTime(1)
    // No Stop: the pass goes on.
    expect(await stop).toMatchObject({ name: 'Error', exit: undefined, failure_class: 'timeout', reason: 'time', message: 'codex ran past 90 s' })
    expect(pids.map(alive)).toEqual([false, false, false])
    expect(fake.said('signals')).toContain('codex SIGTERM\n')
    expect([ended(), b.run.held, b.runner.left(), b.runner.interrupted()]).toEqual([[], false, null, null])
    expect(sent().length).toBeGreaterThan(0)
  })

  it.each<[string, FakeTurn]>([['as it waited for an answer', {}], ['as it tried again', { retried: 'quince' }], ['as it tried again, with its rollout torn', { retried: 'quince', rollout: 'torn' }]])(
    'one that was cut ended in no error of its own, and the pass goes on: %s', async (_, turn) => {
      const b = await bench({ login: false, turn: { ...turn, hang: true } })
      b.runner.begin()
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const stop = failure(b.exec({ timeoutMs: 1_000 }))
      await gate.at('codex')
      vi.advanceTimersByTime(1_000)
      expect(await stop).toMatchObject({ name: 'Error', exit: undefined, failure_class: 'timeout', reason: 'time', message: 'codex ran past 1 s' })
    })

  it('one that ended in an error of nobody stops the pass, though what it started is there still', async () => {
    Object.assign(seen, { elsewhere: join(dir, 'nothing'), impatient: true })
    const b = await bench({ login: false, turn: { failed: 'quince', exit: 1, host: 'stays' } })
    b.runner.begin()
    expect(await failure(b.exec())).toMatchObject({ name: 'Stop', exit: 3, failure_class: 'unknown_error' })
    expect(b.lines).toEqual(['codex said · quince', STAYS])
  })

  it("the control: a runner's exit ends it, where a run with a login is left alone", async () => {
    const { killAgents } = await import('./lib/agents.js')
    const b = await bench({ login: false, turn: { hang: true, commands: ['zsh'] } })
    b.runner.begin()
    const stop = failure(b.exec())
    const pids = [await gate.at('codex'), await gate.at('zsh')]
    killAgents()
    expect(await stop).toMatchObject({ exit: 3, failure_class: 'unknown_error' })
    expect(pids.map(alive)).toEqual([false, false])
  })

  it('waits for what it left in a group of its own to end', async () => {
    // Its cut sweeps another folder, so the host is there after it, and ends when it is told.
    seen.elsewhere = join(dir, 'nothing')
    const b = await bench({ login: false, turn: { host: 'slow' } })
    b.runner.begin()
    const waited = new Promise<number>((done) => { seen.onWait = done })
    let over = false
    const run = b.exec().finally(() => { over = true })
    const host = await gate.at('codex-code-mode-host dropped')
    expect(await Promise.race([waited, run])).toBe(host)
    expect([over, alive(host)]).toEqual([false, true])
    gate.open('codex-code-mode-host dropped')
    expect(await run).toMatchObject({ status: 'ok' })
    expect(alive(host)).toBe(false)
  })

  it('what does not end is told, and not waited for without end', async () => {
    Object.assign(seen, { elsewhere: join(dir, 'nothing'), impatient: true })
    const b = await bench({ login: false, turn: { host: 'stays' } })
    b.runner.begin()
    const stop = failure(b.exec())
    const host = await gate.at('codex-code-mode-host')
    expect(await stop).toMatchObject(UNSWEPT)
    expect([alive(host), b.lines]).toEqual([true, []])
  })

  it.each<[string, FakeTurn, object, string[]]>([
    ['an account limit', { limit: true }, { exit: 3, failure_class: 'account_limited' }, [STAYS]],
    ['the network on', { network: true }, { exit: 5, failure_class: 'network' }, [STAYS]],
  ])('so is one that ends in %s, which the pass stops for', async (_, turn, what, lines) => {
    Object.assign(seen, { elsewhere: join(dir, 'nothing'), impatient: true })
    const b = await bench({ login: false, turn: { ...turn, host: 'stays' } })
    b.runner.begin()
    expect(await failure(b.exec())).toMatchObject(what)
    expect(b.lines).toEqual(lines)
  })

  it.each<[string, FakeTurn, object]>([
    ['the network on', { network: true }, { exit: 5, failure_class: 'network' }],
    ['a reroute', { reroute: 'gpt-6.2-lite' }, { exit: 5, failure_class: 'serving_substitution', reason: 'model' }],
    ['a reroute, and no rollout yet', { reroute: 'gpt-6.2-lite', rollout: 'none' }, { exit: 5, failure_class: 'serving_substitution', reason: 'model' }],
    ['a foreign home', { plants: [{ in: 'home', path: 'plugins/x' }] }, { exit: 6, failure_class: 'foreign_home' }],
    ['no rollout yet', { rollout: 'none' }, { failure_class: 'timeout', reason: 'time' }],
  ])('a cut run stops the pass for what it did: %s', async (_, turn, what) => {
    const b = await bench({ login: false, turn: { ...turn, hang: true } })
    b.runner.begin()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const stop = failure(b.exec({ timeoutMs: 1_000 }))
    await gate.at('codex')
    vi.advanceTimersByTime(1_000)
    expect(await stop).toMatchObject(what)
  })

  it('has no process list, no count beside a login and no link', async () => {
    const b = await bench({ login: false, more: () => { throw new Error('the list was read') } })
    const mark = (): string => readFileSync(join(b.home.dir, '.home-mark'), 'utf8')
    const before = mark()
    b.runner.begin()
    expect(await b.exec()).toMatchObject({ status: 'ok' })
    expect(b.record()).toBeNull()
    b.runner.end()
    expect([fake.said('looks'), existsSync(link(b)), b.lines, seen.swept, mark()]).toEqual(['', false, [], [], before])
    expect(readdirSync(dirname(auth)).sort()).toEqual(['.auth-old', 'auth.json', 'auth.json.lock', 'kept'])
  })

  it('a home a run with a login was left in is no home of a stub pass', async () => {
    const b = await bench({ login: false, more: () => { throw new Error('the list was read') } })
    b.setRecord({ pid: 77, start: START, root: b.root })
    const before = tree(b.home.dir)
    expect(() => b.runner.begin()).toThrow(expect.objectContaining({ exit: 6, message: 'a run with a login was left here · pid 77' }))
    expect(tree(b.home.dir)).toEqual(before)
  })
})

describe('begin', () => {
  it('links the login, and takes what is beside it as it is', async () => {
    const b = await bench()
    b.runner.begin()
    expect([isLink(b), b.record(), readFileSync(auth, 'utf8')]).toEqual([true, null, LOGIN])
  })

  it('refuses while the recorded Codex lives, and changes nothing, at the end of the pass either', async () => {
    const b = await bench({ more: () => [proc(77, 'codex')] })
    const { link: linkLogin } = await import('./lib/codexHome.js')
    linkLogin(b.home)
    b.setRecord({ pid: 77, start: START, root: b.root })
    const before = tree(b.home.dir)
    expect(() => b.runner.begin()).toThrow(expect.objectContaining({ name: 'Refused', exit: 6, message: 'Codex still runs · pid 77' }))
    b.runner.end()
    expect(tree(b.home.dir)).toEqual(before)
    expect(sent()).toEqual([])
  })

  it.each<[string, Proc[]]>([
    ['has ended', []],
    ['is now another process', [proc(77, 'codex', { start: 'Sat Nov 28 11:00:00 2026' })]],
    ['is another pid', [proc(78, 'codex')]],
  ])('clears what the recorded Codex left once it %s', async (_, list) => {
    const b = await bench({ more: () => list })
    b.setRecord({ pid: 77, start: START, root: b.root })
    b.runner.begin()
    expect([readdirSync(b.home.dir).sort(), b.record()]).toEqual([['.home-mark', 'auth.json', 'sessions'], null])
    expect(existsSync(b.root), 'a path that was read is not removed').toBe(true)
  })

  it('one whose start was never read is there while any Codex it does not pass by is', async () => {
    const list = [proc(500, 'codex', { command: 'codex app-server' }), proc(92, 'codex-code-mode-host')]
    const b = await bench({ more: () => list, ignored: [{ pid: 500, start: START, command: 'codex app-server' }] })
    b.setRecord({ pid: 77, start: '', root: b.root })
    expect(() => b.runner.begin()).toThrow(expect.objectContaining({ exit: 6, message: 'Codex still runs · pid 92' }))
    list.pop()
    b.runner.begin()
    expect(b.record()).toBeNull()
  })

  it('one whose start was never read is there while anything works in its folder, whatever its name: a binary may have any', async () => {
    const b = await bench()
    b.setRecord({ pid: 4_000_000, start: '', root: b.root })
    const odd = spawn(fake.file, ['beside', 'odd', 'stays'], { cwd: b.run.place.cwd, stdio: ['pipe', 'pipe', 'ignore'] })
    await gate.at('odd')
    const before = tree(b.home.dir)
    expect(() => b.runner.begin()).toThrow(expect.objectContaining({ name: 'Refused', exit: 6, message: `Codex still runs · pid ${odd.pid}` }))
    expect([tree(b.home.dir), await gate.answers('odd'), sent()]).toEqual([before, true, []])
    gate.open('odd')
    gone(odd.pid!)
    b.runner.begin()
    expect(b.record()).toBeNull()
  })

  it('one whose start was never read is gone where its folder is, and may be there where that cannot be looked at', async () => {
    const b = await bench()
    b.setRecord({ pid: 4_000_000, start: '', root: join(dir, 'runs', 'gone') })
    b.runner.begin()
    expect(b.record()).toBeNull()
    const other = await bench()
    other.setRecord({ pid: 4_000_000, start: '', root: other.root })
    seen.lsofFails = true
    const before = tree(other.home.dir)
    expect(() => other.runner.begin()).toThrow(expect.objectContaining({ name: 'Refused', exit: 6, message: 'what works in the folder of the last run cannot be listed' }))
    expect(tree(other.home.dir)).toEqual(before)
  })

  it('refuses when the list cannot be read, and clears nothing', async () => {
    const b = await bench({ more: () => { throw new Error('the process list cannot be read') } })
    b.setRecord({ pid: 77, start: START, root: b.root })
    const before = tree(b.home.dir)
    expect(() => b.runner.begin()).toThrow('the process list cannot be read')
    expect(tree(b.home.dir)).toEqual(before)
  })

  it('refuses, and again, when what was left cannot be cleared', async () => {
    const b = await bench()
    b.setRecord({ pid: 77, start: START, root: b.root })
    writeFileSync(link(b), '{}\n')
    for (let i = 0; i < 2; i++) {
      expect(() => b.runner.begin()).toThrow(expect.objectContaining({ exit: 6, message: 'auth.json is not the link to the login' }))
      expect([readFileSync(link(b), 'utf8'), existsSync(join(b.home.dir, 'config.toml'))]).toEqual(['{}\n', true])
    }
  })

  it("retires a home that is another's too, found while nobody looked", async () => {
    const b = await bench()
    b.setRecord({ pid: 77, start: START, root: b.root })
    mkdirSync(join(b.home.dir, 'plugins'))
    expect(() => b.runner.begin()).toThrow(expect.objectContaining({ exit: 6, message: 'the home has a plugins folder' }))
    rmSync(join(b.home.dir, 'plugins'), { recursive: true })
    expect(() => b.reopen(auth)).toThrow('not its own')
    expect(existsSync(join(b.home.dir, 'config.toml'))).toBe(true)
  })

  it('retires a home where what nobody staged came while nobody looked, and removes nothing of it', async () => {
    const b = await bench()
    b.setRecord({ pid: 77, start: START, root: b.root })
    writeFileSync(join(b.home.dir, 'x.db'), '')
    const before = readdirSync(b.home.dir).sort()
    expect(() => b.runner.begin()).toThrow(expect.objectContaining({ name: 'Refused', exit: 6, message: `"x.db" in the home is not the runner's` }))
    expect(readdirSync(b.home.dir).sort()).toEqual(before)
    rmSync(join(b.home.dir, 'x.db'))
    expect(() => b.reopen(auth)).toThrow('not its own')
  })

  it.each(SIDES)('one on a stub, that a killed runner left, is there while anything works in its folder: the next pass has %s', async (_, login) => {
    const b = await bench({ login })
    const { pid } = spawnSync('/usr/bin/true')
    b.setRecord({ pid, start: START, root: b.root, stub: true })
    const odd = spawn(fake.file, ['beside', 'odd', 'stays'], { cwd: b.run.place.cwd, stdio: ['pipe', 'pipe', 'ignore'] })
    await gate.at('odd')
    const before = tree(b.home.dir)
    expect(() => b.runner.begin()).toThrow(expect.objectContaining({ name: 'Refused', exit: 6, message: `Codex still runs · pid ${odd.pid}` }))
    expect([tree(b.home.dir), await gate.answers('odd'), sent(), fake.said('looks')]).toEqual([before, true, [], ''])
    gate.open('odd')
    gone(odd.pid!)
    b.runner.begin()
    expect([b.record(), existsSync(join(b.home.dir, 'config.toml'))]).toEqual([null, false])
  })

  it.each(SIDES)('what one on a stub left is foreign as what any left: the next pass has %s', async (_, login) => {
    const b = await bench({ login })
    b.setRecord({ pid: 4_000_000, start: START, root: b.root, stub: true })
    writeFileSync(join(b.home.dir, 'x.db'), '')
    expect(() => b.runner.begin()).toThrow(expect.objectContaining({ name: 'Refused', exit: 6, message: `"x.db" in the home is not the runner's` }))
    expect(() => b.reopen(login ? auth : null)).toThrow('not its own')
  })

  it('refuses a login whose folder cannot be listed, and takes nothing', async () => {
    const b = await bench()
    const before = tree(b.home.dir)
    chmodSync(dirname(auth), 0o300)
    expect(() => b.runner.begin()).toThrow(expect.objectContaining({ name: 'Refused', exit: 2, message: "the login's folder cannot be listed" }))
    chmodSync(dirname(auth), 0o700)
    expect(tree(b.home.dir)).toEqual(before)
  })

  it('reads the list only when a run was left', async () => {
    const b = await bench()
    b.runner.begin()
    expect(fake.said('looks')).toBe('')
  })

  it('refuses a login that is no link of its own there', async () => {
    const b = await bench()
    writeFileSync(link(b), '{}\n')
    expect(() => b.runner.begin()).toThrow(expect.objectContaining({ exit: 6 }))
    expect(readFileSync(link(b), 'utf8')).toBe('{}\n')
  })
})

describe('two passes in one home', () => {
  const own = (login = true): Owner => ({ pid: process.pid, start: psOf(process.pid)!.start, temps: login ? ['.auth-old'] : [] })
  /** Another process that lives: the one that started this one. */
  const other = (): Owner => ({ pid: process.ppid, start: psOf(process.ppid)!.start, temps: [] })
  const taken = (pid: number) => expect.objectContaining({ exit: 6, message: `another pass has the home · pid ${pid}` })
  const all = (b: Bench) => [tree(b.home.dir), tree(dirname(auth)), tree(b.root)]
  /** Goes on once that process is there, or fails with what the runner said when it ended first. */
  const there = (name: string, r: ReturnType<typeof startRunner>): Promise<number> =>
    Promise.race([gate.at(name), r.code.then((code) => { throw new Error(`it ended first: ${code} ${r.said()}`) })])

  /** What a pass that did not begin may try there: each is refused, and nothing is touched. */
  async function triesAll(b: Bench, pid: number): Promise<void> {
    const before = all(b)
    const { clear, link: linkLogin, linkSessions, setRunning, unlinkAuth } = await import('./lib/codexHome.js')
    const second = b.make()
    expect(() => second.begin()).toThrow(taken(pid))
    second.end()
    for (const call of [clear, linkLogin, linkSessions, unlinkAuth, (home: EvalHome) => setRunning(home, null)]) expect(() => call(b.home)).toThrow(taken(pid))
    expect(all(b)).toEqual(before)
  }

  describe.each(SIDES)('with %s', (_, login) => {
    it('A between two runs, B begins: it is refused by the pid of A, nothing is touched, and A goes on to its end', async () => {
      const a = await bench({ login })
      a.runner.begin()
      const { thread } = await a.exec()
      const b = a.make()
      const before = all(a)
      expect(() => b.begin()).toThrow(taken(process.pid))
      b.end()
      expect(all(a)).toEqual(before)
      expect(a.owner()).toEqual(own(login))
      expect(await a.exec({ turn: 2, thread: thread! })).toMatchObject({ status: 'ok' })
      a.runner.end()
      expect([a.owner(), existsSync(link(a))]).toEqual([null, false])
      b.begin()
      expect([a.owner(), isLink(a)]).toEqual([own(login), login])
      b.end()
      expect(a.owner()).toBeNull()
    })

    it('A begins twice: the second is refused as any other', async () => {
      const a = await bench({ login })
      a.runner.begin()
      const before = all(a)
      expect(() => a.runner.begin()).toThrow(taken(process.pid))
      expect(all(a)).toEqual(before)
    })

    it.each<[string, () => Owner]>([
      ['nobody has its pid', () => { const { pid } = spawnSync('/usr/bin/true'); return { pid, start: START, temps: [] } }],
      ['its pid is another process', () => ({ ...other(), start: START })],
      ['its pid is the one that begins', () => ({ ...own(), start: START })],
    ])('A was ended, and %s: B takes the home over', async (__, owner) => {
      const b = await bench({ login })
      b.setOwner(owner())
      b.runner.begin()
      expect([b.owner(), isLink(b)]).toEqual([own(login), login])
      expect(await b.exec()).toMatchObject({ status: 'ok' })
      b.runner.end()
      expect(b.owner()).toBeNull()
    })

    it("what A has is another's by now: A starts nothing, writes no line, and takes no link", async () => {
      const a = await bench({ login })
      a.runner.begin()
      await a.exec()
      a.setOwner(other())
      const before = all(a)
      expect(await failure(a.exec({ turn: 2 }))).toMatchObject({ name: 'Stop', exit: 6, failure_class: 'home_changed', message: `another pass has the home · pid ${process.ppid}` })
      expect(() => a.runner.end()).toThrow(taken(process.ppid))
      expect([all(a), fake.starts().length, a.taken()]).toEqual([before, 1, 'line\n'])
    })

    it('what A has is nobody\'s by now: A starts nothing', async () => {
      const a = await bench({ login })
      a.runner.begin()
      a.setOwner(null)
      expect(await failure(a.exec())).toMatchObject({ name: 'Stop', exit: 6, failure_class: 'home_changed', message: "the home is not this pass's" })
      expect([fake.starts(), a.taken()]).toEqual([[], ''])
    })

    it('a pass that has not begun, or has ended, starts nothing', async () => {
      const a = await bench({ login })
      expect(await failure(a.exec())).toMatchObject({ name: 'Stop', exit: 6 })
      a.runner.begin()
      a.runner.end()
      expect(await failure(a.exec())).toMatchObject({ name: 'Stop', exit: 6 })
      expect([fake.starts(), a.taken()]).toEqual([[], ''])
    })
  })

  it.each([['a login', 'a stub', true], ['a stub', 'a login', false]] as const)('A with %s between two runs, B with %s begins: it is refused', async (_, __, login) => {
    const a = await bench({ login })
    // Opened before A begins: a home with a link in it is none of a stub's.
    const b = new a.CodexRunner({ home: a.reopen(login ? null : auth), stub: login ? STUB : null, ignored: [], out: () => {} })
    a.runner.begin()
    await a.exec()
    const before = all(a)
    expect(() => b.begin()).toThrow(taken(process.pid))
    b.end()
    expect(all(a)).toEqual(before)
  })

  it('A between two runs, and B a process of its own: it ends with 6 by the pid of A, which has all it had', async () => {
    const a = await bench()
    a.runner.begin()
    await a.exec({ run: another(a, 'first') })
    const before = [tree(a.home.dir), tree(dirname(auth))]
    const b = startRunner(a)
    expect([await b.code, b.said()]).toEqual([6, `Refused · 6 ·  ·  · another pass has the home · pid ${process.pid}\nexit 6\n`])
    expect([tree(a.home.dir), tree(dirname(auth))]).toEqual(before)
    expect(fake.starts()).toHaveLength(1)
  })

  it('A a process of its own, between two runs: B is refused while it is there, and takes the home over once A was killed', async () => {
    const b = await bench()
    const a = startRunner(b, { between: true })
    await there('between', a)
    await triesAll(b, a.pid())
    expect(isLink(b)).toBe(true)
    process.kill(a.pid(), 'SIGKILL')
    await a.code
    b.runner.begin()
    expect([b.owner(), isLink(b)]).toEqual([own(), true])
    b.runner.end()
    expect([b.owner(), existsSync(link(b)), readFileSync(auth, 'utf8')]).toEqual([null, false, LOGIN])
  })

  it('A a process of its own, whose Codex runs: B takes neither its link nor its home, and A ends as it would have', async () => {
    const b = await bench({ turn: { hang: true } })
    const a = startRunner(b)
    await there('codex', a)
    await triesAll(b, a.pid())
    expect([await gate.answers('codex'), isLink(b)]).toEqual([true, true])
    gate.open('codex')
    expect([await a.code, a.said()]).toEqual([0, 'done ok\nexit 0\n'])
    expect([fake.said('signals'), existsSync(link(b)), readFileSync(auth, 'utf8'), b.owner()]).toEqual(['', false, LOGIN, null])
  })

  it('A was killed, and its Codex runs: B is refused by the pid of that, and touches nothing', async () => {
    const b = await bench({ turn: { hang: true } })
    const a = startRunner(b)
    const pid = await there('codex', a)
    process.kill(a.pid(), 'SIGKILL')
    await a.code
    const before = all(b)
    const second = b.make()
    expect(() => second.begin()).toThrow(expect.objectContaining({ exit: 6, message: `Codex still runs · pid ${pid}` }))
    second.end()
    expect(all(b)).toEqual(before)
  })

  describe('A was killed, and its Codex left', () => {
    const NEW = 'a new .auth-* is beside the login'
    const came = (name: string): void => writeFileSync(join(dirname(auth), name), '')

    it('a .auth-* after it, which B tells once, with all else done as ever: the next takes it as it is', async () => {
      const b = await bench({ turn: { hang: true } })
      came('.auth-before')
      const a = startRunner(b)
      const pid = await there('codex', a)
      process.kill(a.pid(), 'SIGKILL')
      await a.code
      gate.open('codex')
      gone(pid)
      came('.auth-after')
      const store = tree(dirname(auth))
      expect(() => b.runner.begin()).toThrow(expect.objectContaining({ name: 'Refused', exit: 3, message: NEW }))
      expect([b.owner(), b.record(), existsSync(join(b.home.dir, 'config.toml')), tree(dirname(auth))]).toEqual([null, null, false, store])
      b.runner.begin()
      expect([b.owner()!.temps, isLink(b)]).toEqual([['.auth-after', '.auth-before', '.auth-old'], true])
    })

    const foreign = (b: Bench): void => writeFileSync(join(b.home.dir, 'x.db'), '')
    const replaced = (b: Bench): void => writeFileSync(link(b), '{}\n')
    const LINK = 'auth.json is not the link to the login'
    const FOREIGN = `"x.db" in the home is not the runner's`
    it.each<[string, (b: Bench) => void, string, string[]]>([
      ['its home is foreign', (b) => { symlinkSync(auth, link(b)); foreign(b) }, FOREIGN, [NEW]], ['a link that was replaced', replaced, LINK, [NEW]],
      ['both', (b) => { foreign(b); replaced(b) }, FOREIGN, [NEW, LINK]],
    ])('a .auth-* after it is told too where what B stops for is another thing: %s', async (_, change, message, lines) => {
      const b = await bench()
      b.setRecord({ pid: 77, start: START, root: b.root })
      b.setOwner({ pid: 77, start: START, temps: ['.auth-old'] })
      came('.auth-after')
      change(b)
      expect(() => b.runner.begin()).toThrow(expect.objectContaining({ name: 'Refused', exit: 6, message }))
      expect(b.lines).toEqual(lines)
    })

    it('a run on a stub had no login, and what is beside the one B has is none of its', async () => {
      const b = await bench()
      b.setRecord({ pid: 77, start: START, root: b.root, stub: true })
      b.setOwner({ pid: 77, start: START, temps: [] })
      b.runner.begin()
      expect([b.record(), isLink(b), b.owner()!.temps]).toEqual([null, true, ['.auth-old']])
    })

    it('none after it: B tells of none, though there were some before', async () => {
      const b = await bench({ turn: { hang: true } })
      came('.auth-before')
      const a = startRunner(b)
      const pid = await there('codex', a)
      process.kill(a.pid(), 'SIGKILL')
      await a.code
      gate.open('codex')
      gone(pid)
      b.runner.begin()
      expect([b.record(), isLink(b)]).toEqual([null, true])
    })
  })

  it('a begin that fails gives back what it took', async () => {
    const b = await bench()
    writeFileSync(link(b), '{}\n')
    expect(() => b.runner.begin()).toThrow('auth.json is not the link to the login')
    expect(b.owner()).toBeNull()
    unlinkSync(link(b))
    b.runner.begin()
    expect(b.owner()).toEqual(own())
  })

  it('a run that is left keeps the home for its pass, and no other begins there', async () => {
    const b = await bench({ turn: { hang: true } })
    b.runner.begin()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const stop = failure(b.exec({ timeoutMs: 1_000_000 }))
    await gate.at('codex')
    vi.advanceTimersByTime(1_000_000)
    await stop
    b.runner.end()
    expect([b.owner(), isLink(b)]).toEqual([own(), true])
    expect(() => b.make().begin()).toThrow(taken(process.pid))
  })
})

describe('end', () => {
  it('takes the link and nothing else', async () => {
    const b = await bench()
    b.runner.begin()
    const { 'auth.json': _, '.home-mark': mark, ...before } = tree(b.home.dir)
    const store = tree(dirname(auth))
    b.runner.end()
    const { '.home-mark': left, ...after } = tree(b.home.dir)
    expect([after, tree(dirname(auth))]).toEqual([before, store])
    expect(left, 'the home is nobody\'s').not.toBe(mark)
    expect([b.owner(), b.record()]).toEqual([null, null])
  })

  it('a new .auth-* is told, and the end, which says so, goes on as ever: nothing beside the login is touched, and the next pass takes it for one from before', async () => {
    const b = await bench()
    b.runner.begin()
    writeFileSync(join(dirname(auth), '.auth-new'), '')
    const store = tree(dirname(auth))
    expect(b.runner.end()).toBe(true)
    expect([tree(dirname(auth)), existsSync(link(b)), b.owner(), b.lines]).toEqual([store, false, null, ['a new .auth-* is beside the login']])
    b.runner.begin()
    expect(await b.exec()).toMatchObject({ status: 'ok' })
    expect(b.runner.end()).toBe(false)
  })

  it('a link that is none any more stops the pass, and a new .auth-* is told beside it: both stay', async () => {
    const b = await bench()
    b.runner.begin()
    writeFileSync(join(dirname(auth), '.auth-new'), '')
    unlinkSync(link(b))
    const before = [tree(b.home.dir), tree(dirname(auth))]
    expect(await failure(() => b.runner.end())).toMatchObject({ exit: 6, failure_class: 'link_replaced' })
    expect([[tree(b.home.dir), tree(dirname(auth))], b.lines]).toEqual([before, ['a new .auth-* is beside the login']])
  })

  it('a link that is none any more is told and stays', async () => {
    const b = await bench()
    b.runner.begin()
    unlinkSync(link(b))
    writeFileSync(link(b), '{}\n')
    expect(await failure(() => b.runner.end())).toMatchObject({ name: 'Stop', exit: 6, failure_class: 'link_replaced' })
    expect(readFileSync(link(b), 'utf8')).toBe('{}\n')
  })

  describe.each(SIDES)('with %s', (_, login) => {
    /** A pass that has begun, in a home that was staged. */
    async function staged(): Promise<Bench> {
      const b = await bench({ login })
      const { tellStaged } = await import('./lib/codexHome.js')
      b.runner.begin()
      tellStaged(b.home, b.run.place.staged!)
      return b
    }
    const own = (b: Bench, name: string): string => join(b.home.dir, name)

    it.each<[string, (b: Bench) => void, string, string]>([
      ['a plugins folder', (b) => mkdirSync(own(b, 'plugins')), 'foreign_home', 'the home has a plugins folder'],
      ['a file of nobody', (b) => writeFileSync(own(b, 'x.db'), ''), 'foreign_home', `"x.db" in the home is not the runner's`],
      ['another dial skill', (b) => appendFileSync(own(b, 'skills/dial/SKILL.md'), 'x\n'), 'home_changed', 'the dial skill · changed'],
      ['other hooks', (b) => writeFileSync(own(b, 'hooks.json'), '{}'), 'home_changed', 'hooks.json · changed'],
    ])('a home with what is not its runner\'s is retired, and all in it stays, whether it was to be cleared or not: %s', async (_name, change, failure_class, message) => {
      for (const clears of [true, false]) {
        const b = await staged()
        change(b)
        const { '.home-mark': _mark, ...before } = tree(b.home.dir)
        expect(await failure(() => b.runner.end(clears))).toMatchObject({ name: 'Stop', exit: 6, failure_class, message })
        const { '.home-mark': mark, ...after } = tree(b.home.dir)
        expect([after, Buffer.from(mark!.split(' ')[2]!, 'base64').toString()]).toEqual([before, expect.stringContaining('"made":"retired"')])
      }
    })

    const replaced = (b: Bench): void => {
      rmSync(link(b), { force: true })
      writeFileSync(link(b), '{}\n')
    }
    const LINK = login ? 'auth.json is not the link to the login' : "a stub's home holds no auth.json"
    const NEW = 'a new .auth-* is beside the login'
    it.each<[string, (b: Bench) => void, string]>([
      ['its auth.json is another thing', replaced, LINK],
      ...login ? [[NEW, () => writeFileSync(join(dirname(auth), '.auth-late'), ''), NEW] as [string, (b: Bench) => void, string]] : [],
    ])('a home with what is not its runner\'s is retired too where %s, and both are told', async (_name, change, line) => {
      const b = await staged()
      writeFileSync(own(b, 'x.db'), '')
      change(b)
      const { '.home-mark': _mark, ...before } = tree(b.home.dir)
      expect(await failure(() => b.runner.end(true))).toMatchObject({ name: 'Stop', exit: 6, failure_class: 'foreign_home', message: `"x.db" in the home is not the runner's` })
      const { '.home-mark': mark, ...after } = tree(b.home.dir)
      expect([after, Buffer.from(mark!.split(' ')[2]!, 'base64').toString(), b.lines]).toEqual([before, expect.stringContaining('"made":"retired"'), [line]])
    })

    it('is cleared while it is this pass\'s, and given back after that', async () => {
      const b = await staged()
      mkdirSync(own(b, 'threads/2026'))
      b.runner.end(true)
      expect([readdirSync(b.home.dir).sort(), b.owner(), existsSync(link(b))]).toEqual([['.home-mark', 'sessions'], null, false])
    })

    it('one that cannot be cleared keeps its link and is given back to nobody', async () => {
      const b = await staged()
      mkdirSync(own(b, 'threads/stuck/in'), { recursive: true })
      chmodSync(own(b, 'threads/stuck'), 0o500)
      expect(() => b.runner.end(true)).toThrow(expect.objectContaining({ name: 'Refused', exit: 6, message: 'the home could not be cleared' }))
      expect([b.owner()?.pid, isLink(b)]).toEqual([process.pid, login])
    })

    it('is not cleared where that is not asked', async () => {
      const b = await staged()
      b.runner.end()
      expect([existsSync(own(b, 'config.toml')), b.owner(), existsSync(link(b))]).toEqual([true, null, false])
    })
  })

  it('does nothing before begin()', async () => {
    const b = await bench()
    const { link: linkLogin } = await import('./lib/codexHome.js')
    linkLogin(b.home)
    b.runner.end()
    expect(isLink(b)).toBe(true)
  })
})

describe('the preload', () => {
  /** Runs a script in a process of its own, with the preload or without; only yes and no come back of a process list. */
  function child(script: string, preload: boolean): string {
    writeFileSync(join(dir, 'script.mts'), script)
    writeFileSync(join(dir, 'preload.json'), JSON.stringify({ stub: STUB, waitMs: 0, log: fake.log, file: fake.file }))
    writeFileSync(join(fake.log, 'pids', String(process.pid)), 'codex')
    const preloads = preload ? ['--import', pathToFileURL(join(import.meta.dirname, 'testing', 'codexPreload.ts')).href] : []
    const { stdout, stderr } = spawnSync(process.execPath, ['--import', 'tsx', ...preloads, join(dir, 'script.mts')],
      { cwd: CLI, env: { PATH: '/usr/bin:/bin', HOME: dir, TMPDIR: dir, CODEX_PRELOAD: join(dir, 'preload.json') }, encoding: 'utf8', timeout: 20_000 })
    unlinkSync(join(fake.log, 'pids', String(process.pid)))
    return stdout + stderr
  }
  const lib = (name: string): string => pathToFileURL(join(import.meta.dirname, 'lib', name)).href

  it('sets the one seam every default reads: the list, the wait and the stub', () => {
    const own = { pid: process.pid, ...psOf(process.pid)!, name: 'codex', command: 'codex' }
    expect(child(`
import { isDeepStrictEqual } from 'node:util'
const { readTable, waitForOthers } = await import(${JSON.stringify(lib('codexOthers.ts'))})
const { seam } = await import(${JSON.stringify(lib('codexSeam.ts'))})
console.log('list', isDeepStrictEqual(readTable(), ${JSON.stringify([own])}))
const lines = []
const began = performance.now()
const stop = await waitForOthers([], (line) => lines.push(line)).then(() => 'none', (error) => error.message)
console.log('wait', stop === 'Codex still runs · pid ${process.pid}: pass stopped', lines.length, performance.now() - began < 1500)
console.log('stub', JSON.stringify(seam.stub), seam.waitMs)
`, true)).toBe(`list true\nwait true 1 true\nstub ${JSON.stringify(STUB)} 0\n`)
    expect(fake.said('looks')).toBe('..')
  })

  it('CodexRunner reads that one too, and no other', async () => {
    const b = await bench({ more: () => [proc(77, 'codex')] })
    b.runner.begin()
    await failure(b.exec())
    expect(fake.said('looks')).toBe('.')
    const { setSeam } = await import('./testing/codexPreload.js')
    setSeam({})
    const { seam } = await import('./lib/codexSeam.js')
    expect(seam).toEqual({ stub: null, table: null, waitMs: null })
  })

  it('without it the name of its file is read by nobody', () => {
    expect(child(`const { seam } = await import(${JSON.stringify(lib('codexSeam.ts'))})\nconsole.log(JSON.stringify(seam))`, false))
      .toBe('{"stub":null,"table":null,"waitMs":null}\n')
  })
})

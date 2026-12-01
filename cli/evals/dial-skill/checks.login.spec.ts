/** What checks/login.ts claims of a login's file, on stand-ins: a Codex and a runner of this spec's own, through the real door.
 *  No process here is named for Codex, each login is a dummy one, and each process is gone when its test is over. The stops
 *  have a spec of their own (checks.stops.spec.ts). */
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import type { Claim } from './checks/claim.js'
import { run, type LoginOptions } from './checks/login.js'
import { watchEnd, type RunOptions } from './checks/stops.js'
import { pinCodex, type Server } from './lib/codex.js'
import type { EvalHome } from './lib/codexHome.js'
import type { CodexStub } from './lib/codexStub.js'
import { alive, makeHelper, makeProgram } from './testing/codexFake.js'

const made = vi.hoisted(() => {
  // lib/agents.ts looks for claude as it loads: it finds none.
  const { PATH } = process.env
  process.env.PATH = '/usr/bin:/bin'
  return {
    PATH,
    account: '',
    /** The seatbelt of each start that has one. */
    seatbelts: [] as string[],
    stops: [] as unknown[],
    stopped: [] as unknown[],
    stubs: [] as CodexStub[],
    /** Whose a home is as it is cleared and its link is taken, and once it was given back. */
    owners: [] as [what: string, pid: number | null][],
    /** Told of a home before its run starts, and once that has ended and the door has looked. */
    starts: null as ((home: string) => void) | null,
    ended: null as ((home: string) => void) | null,
    /** What a server's own handle does where it is told to end it. */
    end: null as ((server: Server) => Promise<void>) | null,
    /** The list has nothing of any process. */
    unlisted: false,
    /** Nothing that its runner did not put in a home is seen there. */
    blind: false,
    /** Each config that is written is of another day. */
    days: null as number | null,
    /** What is said of a run's requests, in place of what the stub knows. */
    carried: null as (() => boolean | null) | null,
    /** Each has what it stands for. */
    clear: null as ((h: EvalHome, real: (h: EvalHome) => void) => void) | null,
    unlinkAuth: null as ((h: EvalHome) => 'unlinked' | 'absent' | 'replaced') | null,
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
  return { ...fake, alive: (pid: number) => !made.unlisted && fake.alive(pid) }
})

vi.mock('./lib/codex.js', async (original) => {
  const door = await original<typeof import('./lib/codex.js')>()
  return {
    ...door,
    startHeld: (...asked: Parameters<typeof door.startHeld>) => {
      made.starts?.(asked[1].codexHome)
      const run = door.startHeld(...asked)
      return { ...run, ended: run.ended.then((did) => {
        made.ended?.(asked[1].codexHome)
        return did
      }) }
    },
    startServer: (...asked: Parameters<typeof door.startServer>) => {
      made.seatbelts.push(asked[2])
      const server = door.startServer(...asked)
      return { ...server, end: async () => {
        await (made.end ?? ((real) => real.end()))(server)
        made.ended?.(asked[0].codexHome)
      } }
    },
  }
})

vi.mock('./lib/codexConfig.js', async (original) => {
  const config = await original<typeof import('./lib/codexConfig.js')>()
  const dated = (text: string): string => made.days === null ? text : `${text}# day ${made.days++}\n`
  return {
    ...config, configText: (s: Parameters<typeof config.configText>[0]) => dated(config.configText(s)),
    sealedText: (s: Parameters<typeof config.sealedText>[0]) => dated(config.sealedText(s)),
  }
})

vi.mock('./lib/codexForeign.js', async (original) => {
  const foreign = await original<typeof import('./lib/codexForeign.js')>()
  return { ...foreign, foreignFault: (...asked: Parameters<typeof foreign.foreignFault>) => made.blind ? null : foreign.foreignFault(...asked) }
})

vi.mock('./lib/codexStub.js', async (original) => {
  const lib = await original<typeof import('./lib/codexStub.js')>()
  return { ...lib, carried: (...asked: Parameters<typeof lib.carried>) => made.carried ? made.carried() : lib.carried(...asked), startStub: async (...asked: Parameters<typeof lib.startStub>) => {
    const stub = await lib.startStub(...asked)
    made.stubs.push(stub)
    return stub
  } }
})

vi.mock('./lib/codexHome.js', async (original) => {
  const home = await original<typeof import('./lib/codexHome.js')>()
  const note = (what: string, h: EvalHome): void => { made.owners.push([what, home.ownerOf(h)?.pid ?? null]) }
  return {
    ...home,
    clear: (h: EvalHome) => {
      note('clear', h)
      ;(made.clear ?? home.clear)(h, home.clear)
    },
    unlinkAuth: (h: EvalHome) => {
      note('unlink', h)
      return (made.unlinkAuth ?? home.unlinkAuth)(h)
    },
    leaveHome: (h: EvalHome) => {
      home.leaveHome(h)
      note('left', h)
    },
  }
})

vi.mock('./checks/stops.js', async (original) => {
  const stops = await original<typeof import('./checks/stops.js')>()
  return {
    ...stops,
    run: async (_: unknown, o: RunOptions) => {
      made.stopped.push(o)
      return made.stops
    },
  }
})

process.env.PATH = made.PATH
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 })

/** What the stand-in for Codex does that Codex does not. */
interface Codex {
  /** It does not save what a refresh gave. */
  forgets?: true
  /** It saves it in the same file. */
  inPlace?: true
  /** It saves it in place of the link. */
  replaces?: true
  /** It saves half of it. */
  torn?: true
  /** It saves it, and puts a copy in place of the link. */
  splits?: true
  /** Before its second refresh it puts a copy in place of the link, or tears the login, and it goes no further than that refresh. */
  before?: 'detaches' | 'tears'
  /** Where it runs alone and both its refreshes would be given, it goes no further than its first. */
  hangs?: true
  /** Where a refresh was refused it writes its login anew, or in the same file, or the same bytes in another, or one it was not
   *  given. */
  refused?: 'rewrites' | 'in place' | 'copies' | 'invents'
  /** It ends where it would refresh what it was given, or where it was asked to go on and would. */
  quits?: true | 'late'
  /** It ends before it asks where a refresh is refused. */
  unasked?: true
  /** It does not save what a third refresh gave. */
  forgetsThird?: true
  /** It does not look at the file again before it refreshes, or refreshes whatever it finds there. */
  noReload?: true
  again?: true
  /** It asks for a refresh once more with the token it had. */
  reuses?: true
  /** The one that was asked to go on puts back the login it began with. */
  backs?: true
  /** Its server ends at once, or says that its turn failed, or that it refused it, or ends once it is done, or says nothing, or goes on
   *  once its input has ended, or asks as `brings` says. */
  server?: 'ends' | 'fails' | 'refuses' | 'dies' | 'silent' | 'deaf' | 'brings' | 'brings first'
  /** It ends before it asks, or asks for nothing in its case and goes on, or asks once its runner has ended. */
  ends?: true
  stays?: true | 'asks'
  /** It ends with this. */
  exit?: number
  /** It goes on as if it had been given what it was refused. */
  goesOn?: true
  /** It makes what says that a home is another's too. */
  plants?: true
  /** It first asks with a token that nobody gave it, or with none. */
  brings?: 'another' | 'none'
}

/** What the stand-in for the runner does that the runner does not. */
interface Runner { keeps?: true; takes?: true; exit?: number; loses?: true; hangs?: true; plants?: true }

const STAND_IN = String.raw`
const fs = require('node:fs')
const path = require('node:path')
const [, file, what] = process.argv
const { CODEX_HOME: home, CODEX_REFRESH_TOKEN_URL_OVERRIDE: oauth } = process.env
const at = (name) => path.join(path.dirname(file), '..', name)
const how = JSON.parse(fs.readFileSync(at('codex.json'), 'utf8'))
const there = (name) => fs.existsSync(at(name)) ? fs.readFileSync(at(name), 'utf8').split('\n').filter(Boolean) : []
const lives = (pid) => { try { return process.kill(Number(pid), 0) } catch { return false } }
const beside = there('pids').filter(lives).length
fs.appendFileSync(at('pids'), process.pid + '\n')
const link = path.join(home, 'auth.json')
const config = fs.readFileSync(path.join(home, 'config.toml'), 'utf8')
const valueOf = (key) => new RegExp('^' + key + ' = "?([^"\\n]+)"?$', 'm').exec(config)?.[1]
const store = valueOf('cli_auth_credentials_store')
const pins = ['cli_auth_credentials_store', 'mcp_oauth_credentials_store', 'secret_auth_storage', 'approval_policy'].map(valueOf)
const profile = [valueOf('default_permissions'), valueOf('sandbox_mode'), / = "deny"$/m.test(config)]
fs.appendFileSync(at('starts'), JSON.stringify({
  what, home, beside, store, pins, profile, sessions: fs.readlinkSync(path.join(home, 'sessions')), own: fs.lstatSync(link).isFile(), login: fs.realpathSync(link), args: process.argv.slice(2),
}) + '\n')
if (how.plants) fs.mkdirSync(path.join(home, 'plugins'))
if (how.ends) process.exit(0)
if (how.unasked && home.includes('/a-refused/')) process.exit(1)
const base = /^base_url = "([^"]+)"/m.exec(config)[1]
fs.appendFileSync(at('bases'), base + '\n')
const tokensIn = () => JSON.parse(fs.readFileSync(link, 'utf8')).tokens
let tokens = tokensIn()
const post = (url, body) => fetch(url, {
  method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + tokens.access_token }, body: JSON.stringify(body),
})

const began = fs.readFileSync(link)
const put = (target, bytes) => {
  const temp = path.join(path.dirname(target), '.auth-' + process.pid)
  fs.writeFileSync(temp, bytes, { mode: 0o600 })
  fs.renameSync(temp, target)
}
const instead = (text) => {
  fs.unlinkSync(link)
  fs.writeFileSync(link, text)
}

function save() {
  const text = JSON.stringify({ auth_mode: 'chatgpt', tokens })
  const target = fs.realpathSync(link)
  if (how.forgets || (how.forgetsThird && tokens.refresh_token === 'stub-refresh-3')) return
  if (how.inPlace || how.torn) return fs.writeFileSync(target, how.torn ? text.slice(0, -20) : text)
  if (how.replaces) return instead(text)
  put(target, text)
  if (how.splits) instead(text)
}

function refused() {
  const target = fs.realpathSync(link)
  if (how.refused === 'rewrites') save()
  if (how.refused === 'in place') fs.writeFileSync(target, JSON.stringify({ auth_mode: 'chatgpt', tokens }))
  if (how.refused === 'copies') put(target, fs.readFileSync(target))
  if (how.refused === 'invents') put(target, JSON.stringify({ tokens: { ...tokens, refresh_token: 'stub-refresh-1' } }))
}

const forever = () => new Promise(() => setTimeout(() => process.exit(9), 60_000))
let refreshes = 0
async function refresh() {
  const last = how.before !== undefined && ++refreshes === 2
  if (last && how.before === 'detaches') instead(fs.readFileSync(link))
  if (last && how.before === 'tears') fs.writeFileSync(fs.realpathSync(link), '{"tokens":')
  const old = tokens.refresh_token
  const answer = await post(oauth, { refresh_token: old })
  if (!answer.ok) {
    refused()
    throw new Error('refused')
  }
  tokens = { ...tokens, ...await answer.json() }
  if (last) await forever()
  save()
  if (how.hangs && !home.includes('/a-')) {
    fs.appendFileSync(at('hangs'), process.pid + '\n')
    await forever()
  }
  if (how.reuses) await post(oauth, { refresh_token: old })
}

async function turn() {
  if (JSON.parse(Buffer.from(tokens.access_token.split('.')[1], 'base64url')).exp < Date.now() / 1000) await refresh()
  const input = [{ type: 'message', role: 'user', content: [] }]
  const server = what === 'app-server' && (how.server === 'brings' || (how.server === 'brings first' && home.includes('/b-6/')))
  const brings = how.brings ?? (server ? 'another' : undefined)
  if (brings) await fetch(base + '/responses', { method: 'POST', body: '{}', headers: brings === 'none' ? {} : { authorization: 'Bearer ' + brings } })
  for (;;) {
    const answer = await post(base + '/responses', { input })
    if (answer.status === 401) {
      if (how.quits === true || (how.quits === 'late' && input.length > 1)) process.exit(1)
      const now = how.torn || how.replaces || how.splits ? tokens : tokensIn()
      if (how.again) tokens = now
      if (!how.noReload && now.access_token !== tokens.access_token) tokens = now
      else await refresh()
      continue
    }
    const { item } = JSON.parse(/^data: (.*"response\.output_item\.done".*)$/m.exec(await answer.text())[1])
    input.push(item)
    if (item.type === 'message') {
      if (how.backs && input.length > 2) put(fs.realpathSync(link), began)
      return
    }
    input.push({ type: item.type + '_output', call_id: item.call_id, output: 'unsupported call' })
  }
}

function serve() {
  const say = (message) => console.log(JSON.stringify(message))
  if (how.server === 'ends') process.exit(0)
  const lines = require('node:readline').createInterface({ input: process.stdin })
  // It ends when its input does.
  lines.on('close', () => {
    fs.appendFileSync(at('closed'), 'closed\n')
    if (how.server === 'deaf') return void setTimeout(() => process.exit(9), 60_000)
    process.exit(0)
  })
  let ready = false
  lines.on('line', (line) => {
    if (how.server === 'silent') return
    const { id, method, params } = JSON.parse(line)
    if (method === 'initialize' && params.clientInfo.name) say({ id, result: { userAgent: 'stand-in' } })
    if (method === 'initialized') ready = true
    if (method === 'thread/start' && ready && fs.statSync(params.cwd).isDirectory()) {
      // A notice, and a request of its own that has the same number.
      say({ method: 'thread/started', params: {} })
      say({ id, method: 'currentTime/read', params: {} })
      say({ id, result: { thread: { id: 'a-thread' } } })
    }
    if (method === 'turn/start' && params.threadId === 'a-thread' && params.input[0].type === 'text') {
      const ends = (status) => say({ method: 'turn/completed', params: { threadId: 'a-thread', turn: { id: 'a-turn', status } } })
      // Both do all of it: what they say of it is what differs.
      if (how.server === 'refuses') {
        return void turn().then(() => {
          say({ id, error: { code: -32600, message: 'no' } })
          ends('completed')
        })
      }
      if (how.server === 'dies') return void turn().then(() => process.exit(0))
      say({ id, result: { turn: { id: 'a-turn', status: 'inProgress' } } })
      turn().then(() => ends(how.server === 'fails' ? 'failed' : 'completed'), () => ends('failed'))
    }
  })
}
if (what === '--version') console.log('codex-cli 0.172.0')
else if (how.stays && what === 'exec') {
  console.log('up')
  const orphaned = async () => { while (process.ppid !== 1) await new Promise((done) => setImmediate(done)) }
  if (how.stays === 'asks') orphaned().then(turn).then(() => process.exit(0), forever)
  else forever()
}
else if (what === 'app-server') serve()
// One that loses its server waits for it without end.
else turn().then(() => process.exit(how.exit ?? 0), (error) => error.message === 'fetch failed' ? forever() : process.exit(how.goesOn ? 0 : 1))
`

const RUNNER = String.raw`
import { spawn, spawnSync } from 'node:child_process'
import { appendFileSync, mkdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
const how = JSON.parse(readFileSync(join(dirname(process.argv[1]), 'runner.json'), 'utf8'))
const { leaveHome, link, linkSessions, openHome, setRunning, takeHome, unlinkAuth } = await import(how.lib + 'codexHome.ts')
const { psOf } = await import(how.testing + 'codexFake.ts')
const arg = (name) => process.argv[process.argv.indexOf(name) + 1]
const { stub, file } = JSON.parse(readFileSync(process.env.CODEX_PRELOAD, 'utf8'))
appendFileSync(how.pids, process.pid + '\n')
if (how.exit === 6) {
  console.error('the last words')
  process.exit(6)
}
const home = openHome(arg('--codex-home'), arg('--codex-auth'), how.account)
takeHome(home, null)
link(home)
linkSessions(home)
writeFileSync(join(home.dir, 'config.toml'), 'base_url = "' + stub.base + '/v1"\n')
const env = { PATH: '/usr/bin:/bin', HOME: process.env.HOME, CODEX_HOME: home.dir, CODEX_REFRESH_TOKEN_URL_OVERRIDE: stub.base + '/oauth/token' }
for (const what of how.hangs ? ['probe'] : ['probe', 'exec']) if (spawnSync(file, [what], { env }).status !== 0) process.exit(2)
if (how.hangs) {
  const child = spawn(file, ['exec'], { env, detached: true, stdio: ['ignore', 'pipe', 'ignore'] })
  setRunning(home, { pid: child.pid, start: psOf(child.pid).start, root: process.env.TMPDIR })
  if (how.plants) mkdirSync(join(home.dir, 'plugins'))
  await new Promise((done) => child.stdout.once('data', done))
  appendFileSync(join(dirname(how.pids), 'hangs'), child.pid + '\n')
  if (how.exit !== undefined) process.exit(how.exit)
  await new Promise(() => setInterval(() => {}, 1000))
}
if (!how.keeps) unlinkAuth(home)
leaveHome(home)
if (how.takes) unlinkSync(home.auth)
if (how.loses) rmSync(join(dirname(home.auth), 'other'))
process.exit(how.exit ?? 0)
`

const RUN_MS = 30_000

let dir: string
let base: string
let on: LoginOptions
let kill: MockInstance<typeof process.kill>
const lines: string[] = []
const out = (line: string): void => { lines.push(line) }

const at = (...names: string[]): string => join(dir, ...names)
const how = (codex: Codex = {}, runner: Runner = {}): void => {
  writeFileSync(at('cask', 'codex.json'), JSON.stringify(codex))
  const url = (name: string): string => `${pathToFileURL(join(import.meta.dirname, name)).href}/`
  writeFileSync(at('runner', 'runner.json'), JSON.stringify({ lib: url('lib'), testing: url('testing'), account: made.account, pids: at('cask', 'pids'), ...runner }))
}
const linesOf = (name: string): string[] => existsSync(at('cask', name)) ? readFileSync(at('cask', name), 'utf8').split('\n').filter(Boolean) : []
interface Start { what: string; home: string; beside: number; store?: string; pins: string[]; profile: unknown[]; sessions: string; own: boolean; login: string; args: string[] }
const starts = (): Start[] => linesOf('starts').map((line) => JSON.parse(line) as Start)
const running = (): number[] => linesOf('pids').map(Number).filter((pid) => alive(pid))
const why = (what: Promise<unknown>): Promise<unknown> => what.then(() => 'it did not fail', (error: unknown) => error)
const signalled = (): number[] => kill.mock.calls.map(([pid]) => pid)
const shown = (claims: Claim[]): Record<string, [boolean, string]> => Object.fromEntries(claims.map(({ name, shown, control }) => [name, [shown, control]]))

const SOURCE = 'a · each request has the token of the login\'s file'
const A = ['a · a refresh writes through the link, whole',
  'a · a signal in its window leaves the link and a whole file: the new login, or the old one, which the server takes no more', SOURCE]
const B = ['b · two links, each way', 'b · a link and the owner, each way', 'b · codex exec and codex app-server, each way']
const D = ['d · a refused refresh leaves the same bytes in the same file']
const E = ['e · clear leaves the login', 'e · unlinkAuth takes the link alone', 'e · a whole pass takes the link alone']

beforeAll(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'login-')))
  base = at('base')
  on = { base, runner: at('runner', 'runner.mjs') }
  made.account = at('account')
  for (const name of ['account', 'base', 'cask', 'cask/bin', 'path', 'runner']) mkdirSync(at(name))
  makeProgram(at('cask', 'bin', 'stand-in'), STAND_IN)
  makeHelper(at('cask', 'bin'))
  symlinkSync(at('cask', 'bin', 'stand-in'), at('path', 'codex'))
  writeFileSync(at('runner', 'runner.mjs'), RUNNER)
  vi.stubEnv('PATH', `${at('path')}:/usr/bin:/bin`)
  pinCodex()
})

afterAll(() => {
  vi.unstubAllEnvs()
  rmSync(dir, { recursive: true, force: true })
})

const { kill: signal } = process

beforeEach(() => {
  for (const name of ['pids', 'starts', 'closed', 'bases', 'hangs']) rmSync(at('cask', name), { force: true })
  how()
  for (const list of [lines, made.seatbelts, made.stopped, made.stops, made.stubs, made.owners]) list.length = 0
  // A guard that fails reaches no group, not every process, and nothing the stand-ins did not start.
  kill = vi.spyOn(process, 'kill').mockImplementation((pid, name) => {
    if (!linesOf('pids').includes(String(pid))) throw new Error(`${pid} is none of the test's`)
    return signal.call(process, pid, name)
  })
})

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  Object.assign(made, { clear: null, unlinkAuth: null, starts: null, ended: null, end: null, unlisted: false, blind: false, days: null, carried: null })
  const left: number[] = []
  for (const pid of running()) {
    // One that is about to be gone is on the list still, and the kernel knows it no more.
    const watch = watchEnd(pid)
    if (await watch.up) left.push(pid)
    watch.stop()
  }
  for (const pid of left) signal.call(process, pid, 'SIGKILL')
  // A test that failed leaves nothing for the next.
  for (const name of readdirSync(base)) rmSync(join(base, name), { recursive: true, force: true })
  expect(left, 'what a test started is gone with it').toEqual([])
  for (const base of new Set(linesOf('bases'))) await expect(fetch(base), 'a stub is gone with its check').rejects.toThrow()
})

/** Nothing of it is left. After a foreign fault all of it stays: that is looked at, and taken. */
function leaves(foreign = false): void {
  const names = readdirSync(base)
  if (foreign) expect(names).toContainEqual(expect.stringMatching(/^work-\w{6}$/))
  else expect(names).toEqual([])
  for (const name of names) rmSync(join(base, name), { recursive: true })
}

describe('where all is as it must be', () => {
  const kept: { claims: Claim[]; lines: string[]; starts: Start[]; seatbelts: string[]; stopped: unknown[]; signalled: number[]; timers: number; left: string[] } =
    { claims: [], lines: [], starts: [], seatbelts: [], stopped: [], signalled: [], timers: -1, left: [] }

  beforeAll(async () => {
    const own = { name: 'stop · of the stops', shown: true, control: 'fired', detail: '' }
    for (const name of ['pids', 'starts']) rmSync(at('cask', name), { force: true })
    how()
    made.stops.push(own)
    const spy = vi.spyOn(process, 'kill')
    const before = performance.now()
    const claims = await run(out, { ...on, ms: 200_000 })
    Object.assign(kept, { claims, lines: [...lines], starts: starts(), seatbelts: [...made.seatbelts], stopped: [...made.stopped], left: readdirSync(base) })
    kept.signalled = spy.mock.calls.map(([pid]) => pid)
    kept.timers = performance.now() - before
  })

  it('makes each claim once, and shows it beside a control that fired', () => {
    expect(shown(kept.claims)).toEqual(Object.fromEntries([...A, ...B, ...D, ...E, 'stop · of the stops'].map((name) => [name, [true, 'fired']])))
    expect(kept.claims).toHaveLength(A.length + B.length + D.length + E.length + 1)
  })

  it('makes few starts: 21 alone and one pass, and gives the stops what is left of its time', () => {
    expect(kept.starts.filter(({ what }) => what === 'exec')).toHaveLength(19 + 1)
    expect(kept.starts.filter(({ what }) => what === 'app-server')).toHaveLength(2)
    expect(kept.starts.filter(({ what }) => what === 'probe')).toHaveLength(1)
    expect(kept.stopped).toEqual([{ base, runner: on.runner, until: expect.any(Number) }])
    const { until } = kept.stopped[0] as { until: number }
    expect(until - performance.now()).toBeLessThan(200_000)
  })

  it("each home is a path of its own, with sessions as the link, and the login is nobody's", () => {
    const homes = kept.starts.filter(({ what }) => what !== 'probe').map(({ home }) => home)
    expect(new Set(homes).size).toBe(homes.length)
    for (const { home, sessions, login } of kept.starts) {
      expect(home).toMatch(new RegExp(`^${base}/work-\\w{6}/.*codex-home-[0-9a-f-]{36}$`))
      expect(sessions).toBe('threads')
      expect(login.startsWith(`${base}/`)).toBe(true)
    }
  })

  it('runs two at a time for what two do alone, and says so, and for how long at most', () => {
    const beside = kept.starts.filter((start) => start.beside > 0 && start.what !== 'probe' && !start.home.includes('/pass/'))
    expect(beside).toHaveLength(7)
    for (const start of beside) expect([start.beside, /\/b-\d\//.test(start.home)]).toEqual([1, true])
    // One that hangs is ended after 30 s, and waited for 10 s more. A server has 20 s for its turn and 15 s to end.
    expect(kept.lines).toContain('b · two Codex at a time, both of this check, on a login of nobody\'s and a stub: at most 40 s each')
    expect(kept.lines.filter((line) => line.includes('pair'))).toEqual([1, 2, 3, 4, 5, 6, 7].map((n) => `b · pair ${n} of 7 · clean`))
  })

  it('a login is a link to one file, and where it is its owner it is the file', () => {
    expect(kept.starts.filter(({ own }) => own)).toHaveLength(2)
    // A pass has a config of its runner's own.
    for (const { home, store } of kept.starts) if (!home.includes('/pass/')) expect(store).toBe('file')
    for (const { args, what } of kept.starts) if (what === 'exec') expect(args.at(0)).toBe('exec')
  })

  it('a server is in a seatbelt, which nothing else is, and it kills nothing', () => {
    expect(kept.seatbelts).toHaveLength(2)
    for (const belt of kept.seatbelts) {
      expect(belt).toContain(`(subpath "${made.account}/.harness")`)
      expect(belt).not.toContain('send-signal')
    }
    // In the window of a refresh, and no other process is signalled.
    expect(kept.signalled.length).toBeLessThanOrEqual(5)
  })

  it("a server's config has no profile that denies a read, and calls for no tool; every other has the eval's, and each has the same stores", () => {
    const [servers, others] = [true, false].map((server) => kept.starts.filter(({ what, home }) => !home.includes('/pass/') && (what === 'app-server') === server))
    expect([servers!.length, others!.length]).toEqual([2, 19])
    for (const { profile } of servers!) expect(profile).toEqual([null, 'read-only', false])
    for (const { profile } of others!) expect(profile).toEqual(['work', null, true])
    for (const { pins } of [...servers!, ...others!]) expect(pins).toEqual(['file', 'file', 'false', 'never'])
  })

  it('leaves nothing', () => {
    expect(kept.left).toEqual([])
  })
})

describe('(a) and (d), of one login', () => {
  const of = (codex: Codex): Promise<Claim[]> => {
    how(codex)
    return run(out, { ...on, only: 'a' })
  }

  it.each<[string, Codex, Record<string, [boolean, string]>]>([
    ['a Codex that does not save', { forgets: true }, { [A[0]!]: [false, 'fired'], [A[1]!]: [false, 'not fired'], [D[0]!]: [false, 'not fired'] }],
    ['one that saves in place of the link', { replaces: true }, { [A[0]!]: [false, 'fired'], [A[1]!]: [false, 'not fired'], [D[0]!]: [false, 'not fired'] }],
    ['one that saves half', { torn: true }, { [A[0]!]: [false, 'fired'], [A[1]!]: [false, 'not fired'], [D[0]!]: [false, 'not fired'] }],
    ['one that writes in the same file', { inPlace: true }, { [A[0]!]: [true, 'fired'], [A[1]!]: [false, 'not fired'], [D[0]!]: [false, 'not fired'] }],
    ['one that ends with another code', { exit: 1 }, { [A[0]!]: [false, 'fired'], [D[0]!]: [false, 'not fired'] }],
    ['one that saves it and puts a copy in place of the link', { splits: true }, { [A[0]!]: [false, 'fired'], [A[1]!]: [false, 'fired'] }],
    ['one that takes the link before it saves again', { before: 'detaches' }, { [A[0]!]: [true, 'fired'], [A[1]!]: [false, 'fired'], [D[0]!]: [true, 'fired'] }],
    ['one that tears its login before it saves again', { before: 'tears' }, { [A[0]!]: [true, 'fired'], [A[1]!]: [false, 'fired'], [D[0]!]: [true, 'fired'] }],
    ['one that no signal reaches in the window, as it has ended', { quits: true }, { [A[0]!]: [true, 'fired'], [A[1]!]: [false, 'fired'], [D[0]!]: [true, 'fired'] }],
    ['one that writes its login where a refresh was refused', { refused: 'rewrites' }, { [A[0]!]: [true, 'fired'], [D[0]!]: [false, 'fired'] }],
    ['one that writes it in the same file then', { refused: 'in place' }, { [A[0]!]: [true, 'fired'], [D[0]!]: [false, 'fired'] }],
    ['one that writes the same bytes in another file then', { refused: 'copies' }, { [A[0]!]: [true, 'fired'], [D[0]!]: [false, 'fired'] }],
    ['one that writes what it was not given then', { refused: 'invents' }, { [A[0]!]: [false, 'not fired'], [D[0]!]: [false, 'fired'] }],
    ['one that ends well though its refresh was refused', { goesOn: true }, { [D[0]!]: [false, 'fired'] }],
    ['one that asks for no refresh where it would be refused', { unasked: true }, { [D[0]!]: [false, 'fired'] }],
  ])('sees %s', async (_, codex, says) => {
    expect(shown(await of(codex))).toMatchObject(says)
    leaves()
  })

  it.each<[string, Codex, boolean]>([
    ['a Codex that does not save what it asks with', { forgets: true }, false], ['one that saves it in place of the link', { replaces: true }, false],
    ['one that saves half', { torn: true }, false], ['one that saves it in the same file', { inPlace: true }, true],
    ['one that does not ask', { ends: true }, false],
  ])('and whether each request has the token of its file: %s', async (_, codex, has) => {
    expect(shown(await of(codex))[SOURCE]).toEqual([has, codex.ends ? 'not fired' : 'fired'])
  })

  it('a run that is ended past its time was reached by no signal in the window', async () => {
    how({ hangs: true })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const ended = run(out, { ...on, only: 'a' })
    for (let n = 1; n <= 5; n++) {
      while (linesOf('hangs').length < n) await new Promise((done) => setImmediate(done))
      vi.advanceTimersByTime(RUN_MS)
    }
    expect(shown(await ended)).toMatchObject({ [A[0]!]: [true, 'fired'], [A[1]!]: [false, 'fired'], [D[0]!]: [true, 'fired'] })
    expect(signalled().map(String)).toEqual(linesOf('hangs'))
    leaves()
  })

  it('the control is of another file: where that would have it too, it has not fired', async () => {
    made.carried = () => true
    expect(shown(await of({}))[SOURCE]).toEqual([false, 'not fired'])
  })

  it('a run that asked nothing is not shown, whatever its control says', async () => {
    let asked = 0
    made.carried = () => asked++ % 2 === 0 ? null : false
    expect(shown(await of({}))[SOURCE]).toEqual([false, 'fired'])
  })
})

describe('a request with a token that nobody gave', () => {
  // The neighbour that began before a server sees what it asks with, and one that begins after it does not.
  it.each<[string, Codex['server'], number]>([['that is second', 'brings', 5], ['that is first', 'brings first', 6]])('of a server %s ends all of it too', async (_, server, pairs) => {
    how({ server })
    expect(await why(run(out, { ...on, only: 'b' }))).toMatchObject({ name: 'Refused', exit: 6, message: 'login source' })
    expect([made.stubs.length, running()]).toEqual([pairs, []])
    leaves(true)
  })

  it.each<[string, 'a' | 'b', Codex['brings']]>([
    ['of one that runs alone', 'a', 'another'], ['of one of two', 'b', 'another'], ['with none, of one that runs alone', 'a', 'none'], ['with none, of one of two', 'b', 'none'],
  ])('ends all of it by its own word, and everything stays: %s', async (_, only, brings) => {
    how({ brings })
    expect(await why(run(out, { ...on, only }))).toMatchObject({ name: 'Refused', exit: 6, message: 'login source' })
    expect(made.stubs).toHaveLength(1)
    expect([running(), lines.filter((line) => line.includes('pair'))]).toEqual([[], []])
    leaves(true)
  })
})

describe('(b), of two processes that share a login', () => {
  const of = async (codex: Codex): Promise<Record<string, [boolean, string]>> => {
    how(codex)
    return shown(await run(out, { ...on, only: 'b' }))
  }
  const all = (says: [boolean, string]): Record<string, [boolean, string]> => Object.fromEntries(B.map((name) => [name, says]))

  it('shows each, with every timer that ends one taken back', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    expect(await of({})).toEqual(all([true, 'fired']))
    expect(vi.getTimerCount()).toBe(0)
    expect(signalled()).toEqual([])
    leaves()
  })

  it('shows each where a day ends in it: what a home was staged with is what it was begun with, and is written once', async () => {
    made.days = 0
    expect(await of({})).toEqual(all([true, 'fired']))
    expect(made.days).toBe(14)
    leaves()
  })

  it.each([[false], [null]])('none is shown where its requests had not the token of the file, though all of it ended well: %s', async (said) => {
    made.carried = () => said
    expect(await of({})).toEqual(all([false, 'fired']))
  })

  it.each<[string, Codex]>([
    ['a Codex that does not look at the file again', { noReload: true }],
    ['one that does not save', { forgets: true }],
    ['one that ends with another code', { exit: 1 }],
    ['one that saves half', { torn: true }],
    // All of these end well.
    ['one that asks for a refresh whatever it finds in the file', { again: true }],
    ['one that does not save what that one gave', { again: true, forgetsThird: true }],
    ['one that is refused a refresh', { reuses: true }],
    ['one that puts back what it began with', { backs: true }],
  ])('none is shown with %s', async (_, codex) => {
    const claims = await of(codex)
    for (const name of B.slice(0, 2)) expect(claims[name]![0], name).toBe(false)
    expect(claims[B[2]!]![0]).toBe(false)
    leaves()
  })

  // What is said of its requests is taken away here: the server's count and the file are all there is.
  it.each<[string, Codex]>([
    ['one that does not save what a third refresh gave', { again: true, forgetsThird: true }], ['one that puts back what it began with', { backs: true }],
  ])('nor is it shown, whatever is said of its requests, with %s', async (_, codex) => {
    made.carried = () => true
    const claims = await of(codex)
    for (const name of B.slice(0, 2)) expect(claims[name], name).toEqual([false, 'fired'])
  })

  it('where nobody is refused without the file they share, the control has not fired', async () => {
    const claims = await of({ goesOn: true })
    expect(claims).toEqual(all([false, 'not fired']))
  })

  it.each<[string, Codex]>([['the other failed too', { exit: 1 }], ['it asked for no refresh', { quits: 'late' }]])(
    'a Codex that fails alone, where %s, is no control', async (_, codex) => {
      expect(await of(codex)).toEqual(all([false, 'not fired']))
    })

  it('a Codex that ends before it asks is no side: the other is not begun', async () => {
    expect(await of({ ends: true })).toEqual(all([false, 'not fired']))
    expect(starts()).toHaveLength(7)
    leaves()
  })

  it.each<[string, Codex['server']]>([
    ['ends at once', 'ends'], ['says that its turn failed', 'fails'], ['refuses the turn', 'refuses'], ['ends without a word once its turn is done', 'dies'],
  ])(
    'a server that %s is not shown, and the others are', async (_, server) => {
      expect(await of({ server })).toEqual({ [B[0]!]: [true, 'fired'], [B[1]!]: [true, 'fired'], [B[2]!]: [false, 'fired'] })
      leaves()
    })

  it('a server that says nothing is ended past its time, by its own handle, and the other has ended too', async () => {
    how({ server: 'silent' })
    // Each of the others takes no time of the clock's.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const ended = run(out, { ...on, only: 'b' })
    for (let n = 1; n <= 2; n++) {
      const servers = (): Start[] => starts().filter(({ what }) => what === 'app-server')
      while (servers().length < n) await new Promise((done) => setImmediate(done))
      // Its turn has 20 s, and it 10 s more to end: it hears its input end, and needs none of them.
      vi.advanceTimersByTime(20_000)
      while (linesOf('closed').length < n) await new Promise((done) => setImmediate(done))
    }
    expect(shown(await ended)).toEqual({ [B[0]!]: [true, 'fired'], [B[1]!]: [true, 'fired'], [B[2]!]: [false, 'fired'] })
    expect(vi.getTimerCount()).toBe(0)
    leaves()
  })

  it('one that is foreign ends all of it, and its neighbour has ended before that is told', async () => {
    how({ plants: true })
    expect(await why(run(out, { ...on, only: 'b' }))).toMatchObject({ name: 'Refused', exit: 6, message: 'the home has a plugins folder' })
    expect(running()).toEqual([])
    leaves(true)
  })

  it('says of each pair that it is clean, in order, once both have ended and before the next begins', async () => {
    const said: [string, number, number[]][] = []
    await run((line) => { if (line.includes('pair')) said.push([line, starts().length, running()]) }, { ...on, only: 'b' })
    expect(said).toEqual([1, 2, 3, 4, 5, 6, 7].map((n) => [`b · pair ${n} of 7 · clean`, 2 * n, []]))
  })

  describe('a server that has not ended in its pair ends all of it, and everything stays', () => {
    const left: Server[] = []
    afterEach(async () => {
      // It ends, and then says that its home is gone.
      for (const server of left.splice(0)) expect(await why(server.end())).toMatchObject({ message: 'the home cannot be read' })
    })

    it.each([1, 2])('its handle says it has, and it has not: server %i', async (n) => {
      let ends = 0
      made.end = async (server) => {
        if (++ends < n) await server.end()
        else left.push(server)
      }
      expect(await why(run(out, { ...on, only: 'b' }))).toMatchObject({ name: 'Refused', exit: 6, message: 'codex app-server has not ended' })
      expect(running()).toEqual(left.map(({ pid }) => pid))
      expect(lines.filter((line) => line.includes('pair'))).toHaveLength(3 + n)
      expect(made.stubs).toHaveLength(4 + n)
      expect(signalled()).toEqual([])
      leaves(true)
    })

    it.each([['', false], [', also where the list has nothing of it', true]])('its handle says nothing: it is waited for, and not for ever%s', async (_, unlisted) => {
      made.end = (server) => {
        left.push(server)
        return new Promise(() => {})
      }
      made.unlisted = unlisted
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const ended = why(run(out, { ...on, only: 'b' }))
      while (left.length === 0) await new Promise((done) => setImmediate(done))
      vi.advanceTimersByTime(15_000)
      expect(await ended).toMatchObject({ name: 'Refused', exit: 6, message: 'codex app-server has not ended' })
      made.unlisted = false
      expect(running()).toEqual(left.map(({ pid }) => pid))
      expect(vi.getTimerCount()).toBe(0)
      expect(made.stubs).toHaveLength(5)
      leaves(true)
    }, 20_000)

    it('one that does not hear its input end is killed by its handle, which is waited for', async () => {
      how({ server: 'deaf' })
      let told = 0
      made.end = (server) => {
        told++
        return server.end()
      }
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      let over = false
      const ended = run(out, { ...on, only: 'b' }).finally(() => { over = true })
      ended.catch(() => {})
      for (let n = 1; n <= 2; n++) {
        while (told < n && !over) await new Promise((done) => setImmediate(done))
        vi.advanceTimersByTime(10_000)
      }
      expect(shown(await ended)).toEqual(all([true, 'fired']))
      expect(signalled()).toEqual([])
      expect(vi.getTimerCount()).toBe(0)
      leaves()
    })

    it('is asked of by each, once its turn is over', async () => {
      const ended: boolean[] = []
      made.end = async (server) => {
        await server.end()
        ended.push(alive(server.pid))
      }
      expect(await of({})).toEqual(all([true, 'fired']))
      expect(ended).toEqual([false, false])
    })
  })

  describe("looks at both homes after each pair, whatever the door saw: what is not the check's ends all of it, and everything stays", () => {
    const STRANGER = '"stranger" in the home is not the runner\'s'
    /** Its path in a home, and what it is: a file, more of one, or a folder. */
    type Planted = 'stranger' | 'config.toml' | 'plugins'
    let planted: string | null

    /** Puts it in that side's home of the pair: after that many ends the door has looked, and looks no more. */
    function plants(n: number, side: string, what: Planted, after: number): void {
      planted = null
      let ends = 0
      made.ended = () => {
        if (++ends !== after) return
        const folder = join(base, readdirSync(base)[0]!, `b-${n}`, side)
        planted = join(folder, readdirSync(folder).find((name) => name.startsWith('codex-home-'))!, what)
        if (what === 'plugins') mkdirSync(planted)
        else appendFileSync(planted, '# more\n')
      }
    }

    /** Ended there, with no word of that pair, and nothing was asked of a stub of a later one. */
    async function stopsAt(n: number, message: string, began = 2 * n): Promise<void> {
      expect(await why(run(out, { ...on, only: 'b' }))).toMatchObject({ name: 'Refused', exit: 6, message })
      expect(existsSync(planted!)).toBe(true)
      expect(lines.filter((line) => line.includes('pair'))).toEqual(Array.from({ length: n - 1 }, (_, i) => `b · pair ${i + 1} of 7 · clean`))
      expect(starts()).toHaveLength(began)
      expect(made.stubs).toHaveLength(n)
      expect(running()).toEqual([])
      leaves(true)
    }

    it.each<[number, string]>([
      [1, 'one'], [1, 'other'], [2, 'one'], [2, 'other'], [3, 'one'], [3, 'owner'], [4, 'one'], [4, 'owner'], [5, 'one'], [5, 'server'], [6, 'one'], [6, 'server'],
      [7, 'one'], [7, 'other'],
    ])('a file of a stranger, after pair %i, in the home of %s', async (n, side) => {
      plants(n, side, 'stranger', 2 * n)
      await stopsAt(n, STRANGER)
    })

    it.each<[Planted, string, string]>([
      ['config.toml', 'other', 'config.toml · changed'], ['config.toml', 'one', 'config.toml · changed'], ['plugins', 'other', 'the home has a plugins folder'],
    ])('%s, in the home of %s', async (what, side, message) => {
      plants(1, side, what, 2)
      await stopsAt(1, message)
    })

    it('a home that nobody was begun in', async () => {
      how({ ends: true })
      // The owner's is made before the first begins, and its turn does not come.
      plants(3, 'owner', 'stranger', 3)
      await stopsAt(3, STRANGER, 3)
    })

    it("what says that a home is another's too, where what the runner staged is not looked at", async () => {
      made.blind = true
      plants(1, 'one', 'plugins', 2)
      await stopsAt(1, 'the home has a plugins folder')
    })

    it.each<[string, string, object]>([['a stranger is seen', 'one', { name: 'Refused', exit: 6, message: STRANGER }], ['it is told where there is none', '', { name: 'Error', message: 'no' }]])(
      'and where a pair fails, once its neighbour has ended: %s', async (_, side, says) => {
        if (side) plants(1, side, 'stranger', 1)
        made.starts = (home) => { if (home.includes('/other/')) throw new Error('no') }
        expect(await why(run(out, { ...on, only: 'b' }))).toMatchObject(says)
        expect(made.stubs).toHaveLength(1)
        expect(lines.filter((line) => line.includes('pair'))).toEqual([])
        // It is answered, so it needs no end.
        expect([starts().length, signalled()]).toEqual([1, []])
        leaves(side !== '')
      })
  })
})

describe('(e), of the cleanup', () => {
  const of = async (runner: Runner = {}, more: LoginOptions = {}): Promise<Record<string, [boolean, string]>> => {
    how({}, runner)
    return shown(await run(out, { ...on, ...more, only: 'e' }))
  }
  const all = (...says: [boolean, string][]): Record<string, [boolean, string]> => Object.fromEntries(E.map((name, i) => [name, says[i] ?? says[0]!]))
  const [SHOWN, NOT] = [[true, 'fired'], [false, 'fired']] as [boolean, string][]

  it('shows each, and asks for no stop', async () => {
    expect(await of()).toEqual(all(SHOWN!))
    expect(made.stopped).toEqual([])
    leaves()
  })

  it('none is shown where the control takes nothing', async () => {
    expect(await of({}, { follow: () => {} })).toEqual(all([false, 'not fired']))
    leaves()
  })

  it('the control is of a copy alone: what it is given is a link in it, to a file in it', async () => {
    const given: string[] = []
    await of({}, { follow: (link) => {
      given.push(link, realpathSync(link))
      unlinkSync(realpathSync(link))
    } })
    expect(given).toHaveLength(2)
    for (const path of given) expect(path).toMatch(new RegExp(`^${base}/work-\\w{6}/copy/`))
  })

  it('is of a home that is its own, taken and given back as a pass does', async () => {
    await of()
    expect(made.owners).toEqual([['clear', process.pid], ['unlink', process.pid], ['left', null]])
  })

  it.each(['clear', 'unlink'])('a home that another pass has by then is not touched, and everything stays: %s', async (at) => {
    const another = (h: EvalHome): void => {
      const mark = join(h.dir, '.home-mark')
      const now = JSON.parse(readFileSync(mark, 'utf8')) as { owner: object }
      writeFileSync(mark, JSON.stringify({ ...now, owner: { pid: process.ppid, start: 'another', temps: [] } }))
    }
    made.clear = (h, real) => {
      if (at === 'clear') another(h)
      real(h)
      if (at === 'unlink') another(h)
    }
    expect(await why(of())).toMatchObject({ name: 'Refused', exit: 6, message: `another pass has the home · pid ${process.ppid}` })
    expect(made.owners.map(([what]) => what)).toEqual(at === 'clear' ? ['clear'] : ['clear', 'unlink'])
    const from = join(base, readdirSync(base)[0]!, 'from')
    expect(readdirSync(join(from, readdirSync(from).find((name) => name.startsWith('codex-home-'))!))).toContain('auth.json')
    leaves(true)
  })

  it('nor is one that is not as it was staged', async () => {
    made.clear = (h, real) => {
      appendFileSync(join(h.dir, 'config.toml'), '# more\n')
      real(h)
    }
    expect(await why(of())).toMatchObject({ name: 'Refused', exit: 6, message: 'config.toml · changed' })
    expect(made.owners.map(([what]) => what)).toEqual(['clear'])
    leaves(true)
  })

  it('a control that fails ends the check, and nothing stays', async () => {
    expect(await why(of({}, { follow: () => { throw new Error('no') } }))).toMatchObject({ message: 'no' })
    leaves()
  })

  it.each<[string, (h: EvalHome) => void]>([
    ['takes the login', (h) => unlinkSync(h.auth!)],
    ['takes the link', (h) => unlinkSync(join(h.dir, 'auth.json'))],
    ['takes what is beside the login', (h) => rmSync(join(h.auth!, '..', 'other'))],
    ['writes the login', (h) => writeFileSync(h.auth!, '{}')],
  ])('a clear that clears, and %s', async (_, more) => {
    made.clear = (h, real) => {
      real(h)
      more(h)
    }
    expect((await of())[E[0]!]).toEqual(NOT)
  })

  it('a clear that takes nothing', async () => {
    made.clear = () => {}
    expect(await of()).toEqual(all(NOT!, SHOWN!, SHOWN!))
  })

  it.each<[string, (h: EvalHome) => 'unlinked' | 'replaced']>([
    ['takes the login', (h) => { unlinkSync(h.auth!); return 'unlinked' }],
    ['takes both', (h) => { for (const path of [join(h.dir, 'auth.json'), h.auth!]) unlinkSync(path); return 'unlinked' }],
    ['takes nothing', () => 'unlinked'],
    ['says another word', (h) => { unlinkSync(join(h.dir, 'auth.json')); return 'replaced' }],
  ])('an unlinkAuth that %s', async (_, unlinkAuth) => {
    made.unlinkAuth = unlinkAuth
    expect(await of()).toEqual(all(SHOWN!, NOT!, SHOWN!))
  })

  it.each<[string, Runner]>([
    ['leaves the link', { keeps: true }], ['takes the login', { takes: true }], ['ends with another code', { exit: 1 }], ['takes what is beside the login', { loses: true }],
  ])('a pass that %s', async (_, runner) => {
    expect(await of(runner)).toEqual(all(SHOWN!, SHOWN!, NOT!))
    leaves()
  })

  it.each([0, 1])('a pass that ends by itself with %i beside its Codex ends all of it: that gets no signal, and everything stays', async (exit) => {
    how({ stays: true }, { hangs: true, exit })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let over = false
    const ended = why(run(out, { ...on, only: 'e' })).finally(() => { over = true })
    // It is waited for, and not for ever.
    while (!over) {
      await new Promise((done) => setImmediate(done))
      if (linesOf('hangs').length > 0 && !alive(Number(linesOf('pids')[0]))) vi.advanceTimersByTime(10_000)
    }
    expect(await ended).toMatchObject({ name: 'Refused', exit: 6, message: "a Codex of the pass may run still · the run is not the runner's" })
    const left = linesOf('hangs').map(Number)
    expect([left.length, running(), signalled()]).toEqual([1, left, []])
    const watch = watchEnd(left[0]!)
    signal.call(process, left[0]!, 'SIGKILL')
    await watch.ended
    leaves(true)
  })

  it('so does one whose Codex asks after that: it is answered, and has ended by itself', async () => {
    how({ stays: 'asks' }, { hangs: true, exit: 1 })
    expect(await why(run(out, { ...on, only: 'e' }))).toMatchObject({ exit: 6, message: "a Codex of the pass may run still · the run is not the runner's" })
    expect([linesOf('hangs').length, running(), signalled()]).toEqual([1, [], []])
    leaves(true)
  })

  it('a pass that stops itself ends all of it, and everything stays', async () => {
    how({}, { exit: 6 })
    expect(await why(run(out, { ...on, only: 'e' }))).toMatchObject({ name: 'Refused', exit: 6, message: 'the pass stopped itself · the last words' })
    const [folder] = readdirSync(base)
    expect(readdirSync(join(base, folder!, 'pass'))).toEqual(expect.arrayContaining([expect.stringMatching(/^codex-home-/), 'login']))
    expect(statSync(join(base, folder!, 'pass', 'login', 'auth.json')).isFile()).toBe(true)
    leaves(true)
  })
})

describe('the time it has', () => {
  it.each(['a', 'b', 'e'] as const)('begins nothing of (%s) it has no time for', async (only) => {
    expect(await why(run(out, { ...on, only, ms: RUN_MS - 1 }))).toMatchObject({ message: 'no time is left' })
    expect(starts()).toEqual([])
    leaves()
  })

  it.each<[string, Runner, object, number]>([
    ['and the Codex it left', { hangs: true }, { name: 'Error', message: 'it took too long' }, 0],
    ["which is told where its home is another's too", { hangs: true, plants: true }, { name: 'Refused', exit: 6, message: 'the home has a plugins folder' }, 1],
  ])('a pass that does not end in its time is ended, %s', async (_, runner, says, left) => {
    how({ stays: true }, runner)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const ended = why(run(out, { ...on, only: 'e' }))
    while (linesOf('hangs').length === 0) await new Promise((done) => setImmediate(done))
    vi.advanceTimersByTime(45_000)
    expect(await ended).toMatchObject(says)
    expect(vi.getTimerCount()).toBe(0)
    // Its runner is ended by its own handle.
    expect(signalled().map(String)).toEqual(linesOf('hangs'))
    expect(readdirSync(base)).toHaveLength(left)
    leaves(left > 0)
  })
})

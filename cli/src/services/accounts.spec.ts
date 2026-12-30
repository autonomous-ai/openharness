import { AsyncLocalStorage } from 'node:async_hooks'
import { appendFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { AGAIN_MS } from '../accounts/adding.js'
import { backgroundOf } from '../accounts/background.js'
import { createCoreDoor, type CoreDoor, type Look } from '../accounts/coreDoor.js'
import { stopIn } from '../accounts/stops.js'
import type { ExchangeDeps } from '../accounts/exchange.js'
import { createIdentities } from '../accounts/identity.js'
import { createAccountStore } from '../accounts/store.js'
import type { Account, AccountEngine, AccountState, Heard, Identity, SharedAccount, UsageWindow } from '../accounts/types.js'
import type { AgentLife, AgentView, Asker, CoreApi, ServiceRequests } from '../core/api.js'
import { HISTORY_FOLDERS } from '../accounts/claudeHistory.js'
import { CODEX_HISTORY_FOLDERS } from '../accounts/codexHistory.js'
import { harnessPath } from '../config/harnessHome.js'
import { ADDING, isAdded, isAnothers, signInOver } from '../lib/addingAccount.js'
import type { EngineAccountDeps } from '../lib/engineAccount.js'
import type { SignInStands } from '../lib/engineSignIn.js'
import { LINKED_FILE, profileId } from '../lib/claudeHomes.js'
import { linkClaudeProfile, unlinkClaudeProfile } from '../lib/claudeProfiles.js'
import { LINKED_FILE as CODEX_LINKED } from '../lib/codexHomes.js'
import { linkCodexProfile } from '../lib/codexProfiles.js'
import { createFrameParts } from '../core/frameParts.js'
import { fakeCore } from '../testing/fakeCore.js'
import { PRODUCT_USAGE_ACCOUNT_CHANGE_METRICS, PRODUCT_USAGE_ACCOUNT_METRICS } from '../lib/productUsageContract.js'
import type { RegisteredSession } from '../lib/registry.js'
import { RENAME_TRIES, RENAME_WAIT_MS } from '../lib/secureState.js'
import { createSavedHomeRequest } from '../core/agents/lifecycle.js'
import { answers, silentDisk } from '../testing/silentDisk.js'
import { devicesListenerPath } from '../devices/listenerPath.js'
import { ACCOUNTS_REQUESTS, startAccounts, type AccountsDeps } from './accounts.js'
import { limitsHandler, openDevicesListener } from './devicesListener.js'

/** What the service starts with when it is given no parts: no engine is run here, no shell, and no daemon is asked. */
const real = vi.hoisted(() => ({ shell: {} as Record<string, string>, asked: [] as string[], status: 0, elsewhere: async (): Promise<boolean | null> => false, settingPorts: [] as number[],
  /** Codex's own status read, which a case may stand in for. */
  codex: undefined as ((deps?: { statusEndedByHarness?: () => void }) => Promise<boolean | null>) | undefined,
  /** Of each look over the agents on marked accounts, which agents it looked for; and a wait a case may put before each look
   *  (#6030). */
  looked: [] as string[], beforeLook: null as ((agentId: string) => Promise<void>) | null }))
vi.mock('../accounts/choices.js', async (original) => {
  const choices = await original<typeof import('../accounts/choices.js')>()
  return { ...choices, accountOf: async (...args: Parameters<typeof choices.accountOf>) => {
    // The look over the agents on marked accounts, apart from each agent's own: what joins those looks is pinned by it.
    if (new Error().stack?.includes('lookAtMarked')) real.looked.push(args[0].agentId)
    await real.beforeLook?.(args[0].agentId)
    return choices.accountOf(...args)
  } }
})
vi.mock('node:fs/promises', async (original) => (await import('../testing/silentDisk.js')).withSilentDisk(await original()))
/** What the services ask of a disk and have no answer to yet. */
const questions = vi.hoisted(() => new Set<Promise<unknown>>())
vi.mock('../accounts/answered.js', async (original) => {
  const actual = await original<typeof import('../accounts/answered.js')>()
  return { ...actual, answered: (path: string, ask: () => Promise<unknown>) => {
    const question = actual.answered(path, ask), over = (): void => { questions.delete(question) }
    questions.add(question)
    question.then(over, over)
    return question
  } }
})
vi.mock('../lib/engineAccount.js', async (original) => ({
  ...await original<typeof import('../lib/engineAccount.js')>(),
  // A case that gives its own run has that one's answer read.
  claudeStatus: async (env: NodeJS.ProcessEnv, deps?: EngineAccountDeps) => {
    if (deps?.run) return (await original<typeof import('../lib/engineAccount.js')>()).claudeStatus(env, deps)
    real.status++
    return { loggedIn: false }
  },
  codexSignedIn: async (_env: NodeJS.ProcessEnv, deps?: { statusEndedByHarness?: () => void }) => {
    if (!real.codex) throw new Error('no Codex is asked here')
    return real.codex(deps)
  },
}))
/** A Codex status read whose run Harness ended past its bound (lib/engineAccount.ts): it tells its caller, which counts it. */
const codexEndedByHarness = (): void => {
  real.codex = async (deps) => { deps?.statusEndedByHarness?.(); return false }
  onTestFinished(() => { real.codex = undefined })
}
vi.mock('../lib/loginShellEnv.js', async (original) => ({
  ...await original<typeof import('../lib/loginShellEnv.js')>(), warmLoginShellEnvironment: async () => real.shell,
}))
vi.mock('../agentClient/daemon.js', async (original) => ({
  ...await original<typeof import('../agentClient/daemon.js')>(),
  openDaemon: async (_where: unknown, machineId: string) => ({
    request: async (type: string) => { real.asked.push(`${machineId} ${type}`); return { error: 'UNSUPPORTED' } }, close: () => {},
  }),
}))

// The computer's own processes say nothing of made-up agents.
vi.mock('../accounts/holders.js', () => ({ isHeldElsewhere: () => real.elsewhere() }))
// The automatic setting's own read is accounts/setting.spec.ts: here no daemon of anybody's is asked, only which port would be.
vi.mock('../accounts/setting.js', () => ({ writeSwitchAccounts: ({ port, headers }: { port: number; headers(): Record<string, string> }) => async () => {
  real.settingPorts.push(port)
  expect(headers()).toEqual(expect.any(Object))
  return 'not here'
}, readSwitchAccounts: ({ port, headers }: { port: number; headers(): Record<string, string> }) => async () => {
  real.settingPorts.push(port)
  expect(headers()).toEqual(expect.any(Object))
  return false
} }))
vi.mock('../accounts/computers.js', () => ({
  accountMachines: async () => [{ machineId: 'studio', name: 'Studio', state: 'ready', authMode: 'self', local: false }], isLinked: () => true,
}))

type Json = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
const MINUTE = 60_000, HOUR = 60 * MINUTE
const NOW = 1_790_000_000_000
const W = 'd'.repeat(16), X = 'b'.repeat(16), Y = 'a'.repeat(16)
const HERE: Asker = { local: true, owner: true }
/** The person, from another computer of theirs. */
const AWAY: Asker = { local: false, owner: true, accountOwner: true }

let root = '', home = '', now = NOW
/** What the account says of the automatic setting, as the daemon serves it. */
let switchOn = false
/** How many times the service asked for the automatic setting: each ask is a look at the account, through the gateway. */
let settingAsks = 0
/** What `harness settings switch-accounts` had the service write to the account, and why the next one is not written. */
let settingWrites: boolean[] = [], writeRefusal: string | null = null
/** A case's own: whether it has ended, how often its service reached past that, by a part, a call back or a line, and how
 *  often such a part threw [CaseOver] (#5855). */
interface Case { over: boolean; late: number; thrown: number }
let own: Case = { over: false, late: 0, thrown: 0 }
/** The case whose service runs this: what it started, asked or was told, and all that came of it. */
const serving = new AsyncLocalStorage<Case>()
let logged: string[] = []
/** The product counts asked for, in order. */
let counted: string[] = []
/** Who each folder is signed in as, and what the daemon last heard of its usage, by the folder's name. */
let people: Record<string, Identity>, usage: Record<string, { key: string; windows: UsageWindow[] } | null>
/** How the last sign-in into an account being added stands. */
let stands: SignInStands
/** The identities asked for, by the folder's name, with whether afresh. */
let asked: [string, boolean][]
/** The usage asked for, by the account's id, with whether afresh. */
let usageAsked: [string, string | undefined][]
/** The person's other computer: what it was sent, and what it answers. Null: it is off. */
let other: { sent: Json[]; answer: (() => Promise<Json>) | null }

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'accounts-service-')))
  home = join(root, 'home')
  mkdirSync(home); mkdirSync(join(root, 'data'), { mode: 0o700 })
  own = { over: false, late: 0, thrown: 0 }
  turns = NONE_FOLLOWED
  now = NOW; switchOn = false; settingAsks = 0; settingWrites = []; writeRefusal = null; logged = []; counted = []; real.elsewhere = async () => false; real.looked = []; real.beforeLook = null; people = {}; usage = {}; asked = []; usageAsked = []; stands = 'none'
  other = { sent: [], answer: null }
  for (const level of LEVELS) vi.spyOn(console, level).mockImplementation((...line) => { if (!isLate()) logged.push(line.map(String).join(' ')) })
})
afterEach(async () => {
  own.over = true
  vi.useRealTimers()
  // Its service is never stopped, and the removal below holds the loop: what it asks a disk by then would be taken for a
  // disk that doesn't answer, and the next case's list and add refused (accounts/answered.ts, #6013).
  await answers()
  while (questions.size) await Promise.allSettled(questions)
  vi.restoreAllMocks()
  // A choice still being made as its case ends may write once more.
  rmSync(root, { recursive: true, force: true, maxRetries: 5 })
  for (const file of [LINKED_FILE, CODEX_LINKED]) rmSync(file, { force: true })
})

const nameOf = (account: Pick<Account, 'engine' | 'home'>): string => account.home === null ? `${account.engine} default` : basename(account.home)
const signedIn = (key: string, over: Partial<Extract<Identity, { state: 'in' }>> = {}): Identity =>
  ({ state: 'in', key, email: 'ada@example.invalid', organization: 'Example Org', plan: 'max', ...over })
const read = (usedPercent: number, at = NOW, over: Partial<UsageWindow> = {}): UsageWindow =>
  ({ window: 'five_hour', usedPercent, resetsAt: NOW + 5 * HOUR, at, ...over })
const record = (key: string, name: string | null, over: Partial<SharedAccount> = {}): SharedAccount =>
  ({ engine: 'claude', key, name: { value: name, at: 1 }, place: { value: 100, at: 0 }, number: { value: 2, at: 100 }, ...over })
/** What the other computer holds. */
const holds = (accounts: Heard['accounts'], ...shared: SharedAccount[]) => async () => ({ at: now, cooldowns: [], shared, accounts })
const there = (key: string, ...windows: UsageWindow[]): Heard['accounts'][number] => ({ engine: 'claude', key, windows })

/** Where Harness makes its Claude Code accounts' folders: an account is only ever one of those (#5844). */
const places = (): string => harnessPath('claude-profiles', home)
/** [name]: System default's own folders begin with a dot, and are in the home; the others are Harness's. */
const folder = (name: string): string => { const path = join(name.startsWith('.') ? home : places(), name); mkdirSync(path, { recursive: true }); return path }
/** An account as this release makes one: in Harness's folder, its history linked to System default's (claudeHistory.ts). */
/** A folder of the home, as the shell may name for System default. */
const ofHome = (name: string): string => { const path = join(home, name); mkdirSync(path, { recursive: true }); return path }
const link = async (name: string): Promise<void> => {
  const made = folder(name)
  for (const part of HISTORY_FOLDERS) {
    if (existsSync(join(made, part))) continue
    mkdirSync(join(home, '.claude', part), { recursive: true })
    symlinkSync(join(home, '.claude', part), join(made, part), 'junction')
  }
  await linkClaudeProfile(made)
}

/** The daemon's part in a switch, where a case doesn't say otherwise: an idle agent, and everything asked of it is done. */
const IDLE: Look = { state: 'idle', dialog: null, commands: 0 }
/** The update behind Skip, run by none of these tests. */
const NO_UPDATE: AccountsDeps['codexUpdate'] = { skipped: async () => {}, resumed: async () => {} }
/** A removal stopped by agents that can't go to System default now, the first of [them] named first (#5895). */
const staying = (...them: Json[]): Json => ({ error: 'AGENT_STAYS', agents: them })
const CORE: Pick<AccountsDeps['door'], 'moves' | 'look' | 'settled' | 'rested' | 'closeLimitMenu' | 'waitAtLimitMenu' | 'restart' | 'restartHere' | 'restartEnd' | 'say' | 'interrupt' | 'toDefault' | 'close'> = {
  toDefault: async () => 'done', close: async () => true,
  moves: async () => true, look: async () => IDLE, settled: async () => IDLE, closeLimitMenu: async () => null, waitAtLimitMenu: async () => false,
  // A switch that waits goes on at its agent's turn's end here, as its looks are followed in the switcher's own spec.
  rested: (_row, signal) => new Promise((_, reject) => { signal.addEventListener('abort', () => { reject(signal.reason) }, { once: true }) }),
  restart: async ({ sessionId }) => ({ ran: 'new', sessionId }), restartHere: async ({ sessionId }) => ({ ran: 'new', sessionId }), restartEnd: async () => ({ refused: 'other' }), say: async () => 'taken', interrupt: async () => 'rejected',
}
/** What a late part that returns no promise throws: it can't stall its old service's step, so it ends it. */
class CaseOver extends Error {}
// Such a throw surfaces where the old service doesn't catch it, as the next case runs or after the file: it is dropped here.
// Vitest reports what reaches no listener but its own, so anything else is handed back to it. Never taken off: an old
// service's timer can fire after the file's last case.
for (const event of ['uncaughtException', 'unhandledRejection'] as const) {
  const drop = (error: unknown, ...rest: unknown[]): void => {
    if (error instanceof CaseOver) return
    process.off(event, drop)
    try { Reflect.apply(process.emit, process, [event, error, ...rest]) } finally { process.on(event, drop) }
  }
  process.on(event, drop)
}
const LEVELS = ['log', 'info', 'warn', 'error'] as const
/** Whether this runs for a service whose case is over, as its timers fire and its files answer: what it logs then is none
 *  of any case's, and is only counted. */
function isLate(): boolean {
  const of = serving.getStore()
  if (of?.over) of.late++
  return of?.over === true
}
// Under each case's spy, for the time between cases, when a line goes to the console itself. Never taken off either.
for (const level of LEVELS) {
  const shown = console[level]
  console[level] = (...line: unknown[]) => { if (!isLate()) shown(...line) }
}
/** [value] as a service is given it, every part of it answering only while case [of] runs: the service is never stopped,
 *  and a part it calls after that case, or an answer that comes after it, would reach the next case's root, `turns` and
 *  fakes (#5855). Such a call or answer is counted, and gets a promise that never settles, so the service stops at that
 *  step; a part that returned no promise in its case throws [CaseOver] instead. One never called in its case is taken for
 *  one that returns a promise, as nearly all do. */
function guarded<T>(of: Case, value: T): T {
  const late = <A>(): Promise<A> => { of.late++; return new Promise<A>(() => {}) }
  if (value instanceof Promise) {
    return value.then((answer: unknown) => of.over ? late() : guarded(of, answer), (error: unknown) => {
      if (of.over) return late()
      throw error
    }) as T
  }
  if (typeof value === 'function') {
    let sync = false
    return ((...args: unknown[]) => {
      if (of.over && sync) { of.late++; of.thrown++; throw new CaseOver() }
      if (of.over) return late()
      // What the service gives it to call back, as the end of a turn, runs as the service's own, whoever calls it.
      const answer: unknown = value(...args.map((arg) => typeof arg === 'function' ? calledBack(of, arg as (...args: unknown[]) => unknown) : arg))
      sync = !(answer instanceof Promise)
      return guarded(of, answer)
    }) as T
  }
  if (value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.entries(value).map(([key, part]) => [key, guarded(of, part)])) as T
  }
  return value
}
/** [back], which a service gave one of its parts, run as that service's own; never once its case is over. */
const calledBack = (of: Case, back: (...args: unknown[]) => unknown) => (...args: unknown[]): unknown => {
  if (!of.over) return serving.run(of, () => back(...args))
  of.late++
}
/** The first case's restart, which the second answers, and that case's own (#5855). Set by those two cases alone. */
let held: { release(): void; root: string; case: Case; rowsAfter: number; tell: Service['tell'] } | undefined
/** Whom the service follows for the end of a turn, and that end. */
let turns: { agentIds: string[]; end(agentId: string): void; answered(agentId: string): void }
/** Each case's own: one left from the last case would end a turn on that case's service. */
const noneFollows = (): never => { throw new Error('no service of this case follows turns') }
const NONE_FOLLOWED: typeof turns = { agentIds: [], end: noneFollows, answered: noneFollows }

interface Service {
  ask(type: string, payload?: Json, asker?: Asker, closed?: AbortSignal): Promise<Json>
  /** What the core tells of its agents. */
  tell(event: AgentLife): void
  /** What each agent's frame was given, in order. */
  published: [agentId: string, fields: Json][]
}
/** The core's own keeping of what services put on a row, which outlives the service that did. */
function keeping(row: AgentView): { parts: CoreApi['agents']['publishFrame']; shown: () => Json } {
  const core = fakeCore({ agents: { byAgent: () => row } })
  const parts = createFrameParts({ core, epoch: () => row.frameEpoch, log: () => {} })
  return { parts: (session, fields) => parts.scope('accounts', core).agents.publishFrame!(session, fields), shown: () => parts.read(row.agentId) as Json }
}
function started(over: Partial<AccountsDeps> = {}, machineId = '', put?: CoreApi['agents']['publishFrame']): Service {
  let tell: (event: AgentLife) => void = () => {}
  const published: Service['published'] = []
  // Its own test's: one that ends late is none of the next test's.
  const into = counted, mine = own
  const requests: ServiceRequests = serving.run(mine, () => startAccounts(
    fakeCore({ dataDir: join(root, 'data'), daemon: { machineId: () => machineId }, count: (metric) => { into.push(metric) }, agents: {
      follow: (listener, options) => { expect(options).toEqual({ each: true, frames: true }); tell = listener; return () => {} },
      publishFrame: (session, fields) => {
        put?.(session, fields)
        // The same again is dropped on the way (framePublisher.ts), and nothing where there was nothing changes no row.
        const was = published.findLast(([agentId]) => agentId === session.agentId)?.[1] ?? {}
        if (JSON.stringify(was) !== JSON.stringify(fields)) published.push([session.agentId, JSON.parse(JSON.stringify(fields)) as Json])
      },
    } }),
    guarded(mine, {
      // No background commands, unless a test runs some: no process is read here.
      background: async () => ({ count: 0, lines: [], left: async () => [] }), startedBy: async () => ({ leave: () => {}, isOver: async () => true, end: async () => 0 }),
      // No installer is ever run here.
      codexUpdate: NO_UPDATE,
      home, now: () => now, env: async () => ({ PATH: '' }), shellAnswers: async () => true, switchAccounts: async () => { settingAsks++; return switchOn },
      writeSwitchAccounts: async (on) => {
        if (writeRefusal) return writeRefusal
        settingWrites.push(on)
        switchOn = on
        return null
      },
      identities: { read: async (account, fresh = false) => {
        asked.push([nameOf(account), fresh])
        return people[nameOf(account)] ?? { state: 'out' }
      } },
      door: {
        usage: async (_engine, id, asked) => {
          usageAsked.push([id, asked])
          return usage[Object.keys(usage).find((name) => idOf(name) === id) ?? ''] ?? null
        },
        endSignIn: async () => {},
        signInStands: async () => stands,
        ...CORE,
      },
      tellDials: async () => {},
      local: async () => ({ machineId: 'here', request: vi.fn(), close: () => {}, watch: async (agentIds, heard) => {
        const tell = (type: string) => (agentId: string): void => heard(agentId, { type, payload: {} })
        turns = { agentIds, end: tell('turn_ended'), answered: tell('commander_question_close') }
        return true
      } }),
      machines: async () => [{ machineId: 'studio', name: 'Studio', state: other.answer ? 'ready' : 'offline', authMode: 'self', local: false }],
      linked: () => true,
      open: (async () => ({
        request: async (_type: string, payload: Json) => { other.sent.push(JSON.parse(JSON.stringify(payload))); return JSON.parse(JSON.stringify(await other.answer!())) },
        close: () => {},
      })) as unknown as ExchangeDeps['open'],
      ...over,
    })))
  return {
    ask: async (type, payload = {}, asker = HERE, closed) => await serving.run(mine, () => requests[type]!(payload, asker, closed)) as Json,
    tell: (event) => { serving.run(mine, () => { tell(event) }) }, published,
  }
}
const idOf = (name: string): string => name.endsWith(' default')
  ? profileId(name.split(' ')[0] as AccountEngine, 'default') : profileId('claude', join(places(), name))
const claude = (list: Json): Json => list.engines[0]
const list = async (service: Service, payload: Json = {}): Promise<Json> => claude(await service.ask('accounts_list', payload))
const rows = (engine: Json, ...fields: string[]) => engine.accounts.map((row: Json) => fields.map((field) => row[field]))
/** Once it has started: a change waits for the look it starts with, and takes longer than what follows that. */
const isUp = (service: Service) => service.ask('accounts_update', { engine: 'claude', action: 'dismiss' })
const settled = () => new Promise((resolve) => setTimeout(resolve, 20))
const loopTurn = () => new Promise((resolve) => { setImmediate(resolve) })

describe('the list', () => {
  it('has System default and each added account with who is signed in there, its usage and whether it is in use', async () => {
    await link('work')
    people = { 'claude default': signedIn(W), work: signedIn(X, { email: 'grace@example.invalid', plan: 'pro' }) }
    usage = { 'claude default': { key: W, windows: [read(10)] }, work: { key: X, windows: [read(40)] } }
    const answer = await started().ask('accounts_list')
    expect(answer).toEqual({ engines: [{
      engine: 'claude',
      switchesAgents: true,
      accounts: [
        { id: idOf('claude default'), key: W, number: null, name: null, made: false, email: 'ada@example.invalid', organization: 'Example Org', plan: 'max', state: 'in', inUse: true, limitedUntil: null, usage: [read(10)], agents: [] },
        { id: idOf('work'), key: X, number: 1, name: null, made: true, email: 'grace@example.invalid', organization: 'Example Org', plan: 'pro', state: 'in', inUse: false, limitedUntil: null, usage: [read(40)], agents: [] },
      ],
      newAgents: idOf('claude default'), left: 0, notHere: [],
    }, {
      engine: 'codex',
      switchesAgents: true,
      accounts: [{ id: idOf('codex default'), key: null, number: null, name: null, made: false, email: null, organization: null, plan: null, state: 'out', inUse: true, limitedUntil: null, usage: [], agents: [] }],
      newAgents: idOf('codex default'), left: 0, notHere: [],
    }] })
  })

  // An app offers a Codex switch only on a computer whose list says so: Harness 0.7.85 takes an app's tap on a Codex agent
  // and copies its conversation, with no writer's lock looked at and no way back (#5982).
  it("says of each engine that its agents switch here, Codex's too", async () => {
    const { engines } = await started().ask('accounts_list') as { engines: Json[] }
    expect(engines.map(({ engine, switchesAgents }) => [engine, switchesAgents])).toEqual([['claude', true], ['codex', true]])
  })

  // The apps name System default by this id with no machine id; the core's process has one (#5962).
  it.each(['machine-1', ''])('accounts_list names System default by 94f419e212902b56 whatever machine id the core has (%j)', async (machineId) => {
    await link('work')
    expect(rows(await list(started({}, machineId)), 'id')).toEqual([['94f419e212902b56'], [profileId('claude', join(places(), 'work'))]])
  })

  it("takes no reading for an account's that is another's", async () => {
    await link('work')
    people = { work: signedIn(X) }
    usage = { work: { key: W, windows: [read(100)] } }
    expect(rows(await list(started()), 'usage', 'limitedUntil')).toEqual([[[], null], [[], null]])
  })

  it('asks for an account afresh, and for its usage, when told to', async () => {
    await link('work')
    const service = started()
    await list(service, { refresh: idOf('work') })
    expect(asked).toEqual(expect.arrayContaining([['claude default', false], ['work', true], ['codex default', false]]))
    // Claude Code's own /usage, which stands 5 minutes, is asked again for that account alone (#5807).
    people = { 'claude default': signedIn(W), work: signedIn(X) }
    usageAsked = []
    await list(service, { refresh: idOf('work') })
    expect(usageAsked).toEqual(expect.arrayContaining([[idOf('claude default'), undefined], [idOf('work'), 'fresh']]))
  })

  it('keeps the key of one signed out, shows it no usage, and changes nothing for one it could not ask', async () => {
    await link('work'); await link('home')
    people = { work: signedIn(X), home: signedIn(Y) }
    usage = { work: { key: X, windows: [read(40)] }, home: { key: Y, windows: [read(50)] } }
    const service = started()
    await list(service)
    people = { work: { state: 'out' }, home: { state: 'unknown' } }
    expect(rows(await list(service), 'key', 'state', 'usage')).toEqual([[null, 'out', []], [X, 'out', []], [Y, 'unknown', [read(50)]]])
  })

  it('says which account one is the same as, and once that System default is an added one too', async () => {
    await link('work'); await link('again')
    people = { 'claude default': signedIn(X), work: signedIn(X), again: signedIn(X) }
    usage = { again: { key: X, windows: [read(40)] } }
    const service = started()
    const before = await list(service)
    expect(before.accounts.map((row: Json) => [row.sameAs, row.usage])).toEqual([[undefined, [read(40)]], [idOf('claude default'), [read(40)]], [idOf('claude default'), [read(40)]]])
    expect(before.sameAsDefault).toBe(before.accounts[1].id)
    const after = claude(await service.ask('accounts_update', { engine: 'claude', action: 'dismiss' }))
    expect(after).not.toHaveProperty('sameAsDefault')
    expect(await list(started())).not.toHaveProperty('sameAsDefault')
  })

  // Two folders with one login are two accounts (#6416): each row shows its own agents, and Move all's count is the same.
  it('shows each agent under the account it runs in, also where two have one login', async () => {
    await link('work'); await link('again')
    people = { 'claude default': signedIn(X), work: signedIn(X), again: signedIn(X) }
    const on = (agentId: string, name: string): AgentView => {
      const its = name === 'default' ? ofHome('.claude') : folder(name)
      return { agentId, engine: 'claude', active: true, claudeHome: name === 'default' ? null : its, transcriptPath: join(its, 'projects', 'p', `${agentId}.jsonl`) } as AgentView
    }
    const service = started({ rows: async () => [on('a', 'default'), on('b', 'again'), on('c', 'work'), on('d', 'again')] })
    expect(rows(await list(service), 'agents')).toEqual([[['a']], [['c']], [['b', 'd']]])
  })

  it("says until when an account is at its limit, and not for one model's week alone", async () => {
    await link('work')
    people = { 'claude default': signedIn(W), work: signedIn(X) }
    usage = {
      'claude default': { key: W, windows: [read(100, NOW, { window: 'model', model: 'Opus' })] },
      work: { key: X, windows: [read(100), read(100, NOW, { window: 'seven_day', resetsAt: NOW + 50 * HOUR })] },
    }
    expect(rows(await list(started()), 'limitedUntil')).toEqual([[null], [NOW + 50 * HOUR]])
  })

  it('of 32 accounts with long names and their usage stays under 20 KB', async () => {
    for (let i = 10; i < 42; i++) {
      await link(`a${i}`)
      people[`a${i}`] = signedIn(`${i}`.repeat(8), { email: `somebody.with.a.long.name.${i}@example.invalid`, organization: 'An Organization With A Long Name' })
      usage[`a${i}`] = { key: `${i}`.repeat(8), windows: [read(40), read(40, NOW, { window: 'seven_day' })] }
    }
    const service = started()
    for (const { id } of (await list(service)).accounts.slice(1)) await service.ask('accounts_update', { engine: 'claude', action: 'rename', id, name: 'n'.repeat(64) })
    const answer = await service.ask('accounts_list')
    expect(claude(answer).accounts).toHaveLength(33)
    expect(Buffer.byteLength(JSON.stringify(answer))).toBeLessThan(20 * 1024)
  })

  it('comes after 20 s with what is known when an engine does not answer, and has the rest the next time', async () => {
    await link('work')
    people = { work: signedIn(X) }
    let answer: ((identity: Identity) => void) | undefined
    const service = started({ identities: { read: (account) => nameOf(account) === 'work' ? new Promise((resolve) => { answer = resolve }) : Promise.resolve({ state: 'out' }) } })
    await settled()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const late = list(service)
    while (!answer) await new Promise((resolve) => setImmediate(resolve))
    await vi.advanceTimersByTimeAsync(20_000)
    expect(rows(await late, 'state')).toEqual([['out'], ['unknown']])
    vi.useRealTimers()
    answer!(people.work)
    await settled()
    expect(rows(claude(await service.ask('accounts_update', { engine: 'claude', action: 'use', id: idOf('work') })), 'state')).toEqual([['out'], ['in']])
  })
})

describe('an account whose usage was read and said nothing (#5819)', () => {
  const unavailable = (engine: Json) => Object.fromEntries(engine.accounts.map((row: Json) => [row.id, row.usageUnavailable]))
  const door = (usage: CoreDoor['usage']): Partial<AccountsDeps>['door'] =>
    ({ ...CORE, usage, endSignIn: async () => {}, signInStands: async () => 'none' })

  it('says so, and nothing of one with a reading, signed out, or of a model\'s week alone', async () => {
    await link('work'); await link('home')
    people = { 'claude default': signedIn(W), work: signedIn(X), home: signedIn(Y) }
    const said: Record<string, { key: string; windows: UsageWindow[] } | null> = {
      [idOf('claude default')]: { key: W, windows: [read(10)] },
      [idOf('home')]: { key: Y, windows: [read(5, NOW, { window: 'model', model: 'opus' })] },
    }
    const service = started({ door: door(async (_engine, id) => said[id] ?? null) })
    expect(unavailable(await list(service))).toEqual({ [idOf('claude default')]: undefined, [idOf('work')]: true, [idOf('home')]: true })
    expect(unavailable(((await service.ask('accounts_list', {})) as Json).engines[1])).toEqual({ [idOf('codex default')]: undefined })
  })

  it('says nothing while its read is still running, and so once it has ended with nothing', async () => {
    await link('work')
    people = { 'claude default': signedIn(W), work: signedIn(X) }
    let answer: ((usage: null) => void) | undefined
    const usage = vi.fn(async (_engine: string, id: string) => id === idOf('work') && !answer
      ? new Promise<null>((resolve) => { answer = resolve })
      : null)
    const service = started({ door: door(usage) })
    await settled()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const late = list(service)
    while (!answer) await new Promise((resolve) => setImmediate(resolve))
    await vi.advanceTimersByTimeAsync(20_000)
    expect(unavailable(await late)[idOf('work')]).toBeUndefined()
    vi.useRealTimers()
    answer!(null)
    await settled()
    expect(unavailable(await list(service))[idOf('work')]).toBe(true)
  })

  it('is forgotten once another account signs in to that folder, until it is read', async () => {
    await link('work')
    people = { 'claude default': signedIn(W), work: signedIn(X) }
    let hold = false, held: (() => void) | undefined
    const service = started({ door: door(async (_engine, id) => { if (hold && id === idOf('work')) await new Promise<void>((resolve) => { held = resolve }); return null }) })
    expect(unavailable(await list(service))[idOf('work')]).toBe(true)
    people.work = signedIn(Y); hold = true
    await settled()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const late = list(service)
    while (!held) await new Promise((resolve) => setImmediate(resolve))
    await vi.advanceTimersByTimeAsync(20_000)
    expect(unavailable(await late)[idOf('work')]).toBeUndefined()
    vi.useRealTimers()
    held()
  })
})

describe("an account whose sign-in Codex didn't answer (#6006)", () => {
  const LINE = "Codex may be waiting for keychain access. Allow it, then refresh."
  const shown = (engine: Json) => engine.accounts.map((row: Json) => [row.state, 'unknownLine' in row ? row.unknownLine : 'none'])

  it('carries its identity\'s line to the apps, and nothing where there is none', async () => {
    people = { 'claude default': { state: 'unknown' }, 'codex default': { state: 'unknown', unknownLine: LINE } }
    const service = started()
    const { engines } = await service.ask('accounts_list', {})
    expect([shown(engines[0]), shown(engines[1])]).toEqual([[['unknown', 'none']], [['unknown', LINE]]])
    people['codex default'] = { state: 'out' }
    expect(shown((await service.ask('accounts_list', { refresh: idOf('codex default') })).engines[1])).toEqual([['out', 'none']])
  })

  it('carries it to the tools\' list by label', async () => {
    people = { 'codex default': { state: 'unknown', unknownLine: LINE } }
    const { engines } = await started().ask('accounts_list', { labels: true })
    expect(engines[1].accounts).toMatchObject([{ label: 'System default', state: 'unknown', unknownLine: LINE }])
    expect('unknownLine' in engines[0].accounts[0]).toBe(false)
  })
})

describe('where new agents start', () => {
  const start = (service: Service): Promise<Json> => service.ask('accounts_list', { newAgents: true })

  it("is each engine's account in use with its folder, with no sign-in, usage or other computer asked", async () => {
    await link('work')
    other.answer = holds([there(X)])
    const service = started()
    await isUp(service)
    other.sent = []; asked = []; now += 2 * MINUTE
    expect(await start(service)).toEqual({ engines: [
      { engine: 'claude', newAgents: idOf('claude default'), newAgentsHome: null }, { engine: 'codex', newAgents: idOf('codex default'), newAgentsHome: null },
    ] })
    // One picked just before is in it.
    const picked = service.ask('accounts_update', { engine: 'claude', action: 'use', id: idOf('work') })
    expect(claude(await start(service))).toEqual({ engine: 'claude', newAgents: idOf('work'), newAgentsHome: join(places(), 'work') })
    expect(asked).toEqual([])
    await picked
    expect(other.sent).toEqual([])
  })

  it('says a picked one whose folder is gone, in place of System default, until it is back or another is picked', async () => {
    await link('work')
    const service = started()
    await service.ask('accounts_update', { engine: 'claude', action: 'use', id: idOf('work') })
    await service.ask('accounts_update', { engine: 'claude', action: 'rename', id: idOf('work'), name: 'Work' })
    const id = idOf('work')
    renameSync(join(places(), 'work'), join(places(), 'elsewhere'))
    expect(claude(await start(service))).toEqual({ engine: 'claude', newAgents: id, missing: true, name: 'Work', number: 1 })
    // The list too: nothing says that agents start on System default.
    const answer = await list(service)
    expect([answer.newAgents, ...rows(answer, 'inUse')]).toEqual([id, [false], [true]])
    renameSync(join(places(), 'elsewhere'), join(places(), 'work'))
    expect(claude(await start(service))).toMatchObject({ newAgents: id, newAgentsHome: join(places(), 'work') })
    rmSync(join(places(), 'work'), { recursive: true })
    await service.ask('accounts_update', { engine: 'claude', action: 'use', id: idOf('claude default') })
    expect(claude(await start(service))).toEqual({ engine: 'claude', newAgents: idOf('claude default'), newAgentsHome: null })
  })

  it('and the list say the same of a picked one whose folder is gone, while what its engine said of it stands for its minute', async () => {
    await link('work')
    people = { work: signedIn(X) }; usage = { work: { key: X, windows: [read(61)] } }
    const service = started(), shown = ['state', 'email', 'usage', 'inUse']
    await service.ask('accounts_update', { engine: 'claude', action: 'use', id: idOf('work') })
    const before = rows(await list(service), ...shown)[1]
    expect(before).toEqual(['in', 'ada@example.invalid', [read(61)], true])
    renameSync(join(places(), 'work'), join(places(), 'elsewhere'))
    expect(claude(await start(service))).toMatchObject({ missing: true })
    const gone = ['missing', null, [], true]
    // A change is answered from memory, so also before anything was read again.
    expect(rows(claude(await service.ask('accounts_update', { engine: 'claude', action: 'rename', id: idOf('work'), name: 'Work' })), ...shown)[1]).toEqual(gone)
    expect(rows(await list(service), ...shown)[1]).toEqual(gone)
    renameSync(join(places(), 'elsewhere'), join(places(), 'work'))
    expect(rows(await list(service), ...shown)[1]).toEqual(before)
  })

  describe('with the automatic setting (#5661)', () => {
    const limit = (key: string) => ({ engine: 'claude', key, window: 'five_hour', until: now + HOUR, hitAt: now })
    /** `work` in use, `spare` after it, both signed in and read. */
    const two = async (on: boolean): Promise<Service> => {
      await link('work'); await link('spare')
      people = { work: signedIn(X), spare: signedIn(Y) }
      switchOn = on
      const service = started()
      await service.ask('accounts_update', { engine: 'claude', action: 'use', id: idOf('work') })
      await list(service)
      return service
    }

    it('is written for harness settings switch-accounts: to the account, and an agent\'s yes is logged, not its name (#5953)', async () => {
      const service = await two(false)
      expect(await service.ask('accounts_update', { action: 'automatic', enabled: true, byAgent: 'SECRET-NAME-MARKER' })).toEqual({ automatic: true })
      expect(await service.ask('accounts_update', { action: 'automatic', enabled: false })).toEqual({ automatic: false })
      expect(settingWrites).toEqual([true, false])
      expect(logged.filter((line) => line.includes('automatic switch'))).toEqual(['[accounts] automatic switch on by an agent, which says the person said yes'])
      expect(logged.join('\n')).not.toContain('SECRET-NAME-MARKER')
    })

    it('says why the setting was not written, and refuses what is no on or off', async () => {
      const service = await two(false)
      writeRefusal = 'Sign in to Harness to change this.'
      expect(await service.ask('accounts_update', { action: 'automatic', enabled: true })).toEqual({ error: 'NOT_WRITTEN', message: 'Sign in to Harness to change this.' })
      expect(await service.ask('accounts_update', { action: 'automatic', enabled: 'yes' })).toEqual({ error: 'INVALID_REQUEST' })
      expect(settingWrites).toEqual([])
    })

    // Each ask is a look at the account, which wakes the gateway: a computer that never meets a limit never pays for it.
    it('is not asked as the service starts, nor as accounts are read and agents start with no limit anywhere; a limit asks it', async () => {
      const service = await two(true)
      expect(claude(await start(service))).toMatchObject({ newAgents: idOf('work') })
      await list(service)
      await settled()
      expect(settingAsks).toBe(0)
      await service.ask('accounts_sync', { at: now, cooldowns: [limit(X)] }, AWAY)
      await vi.waitFor(() => { expect(settingAsks).toBeGreaterThan(0) })
    })

    it('on: skips the account in use while it is at its limit, which stays in use, and is back at its reset', async () => {
      const service = await two(true)
      await service.ask('accounts_sync', { at: now, cooldowns: [limit(X)] }, AWAY)
      expect(claude(await start(service))).toEqual({ engine: 'claude', newAgents: idOf('spare'), newAgentsHome: join(places(), 'spare') })
      const shown = await list(service)
      expect([shown.newAgents, rows(shown, 'inUse').flat()]).toEqual([idOf('spare'), [false, true, false]])
      now += HOUR + MINUTE
      expect(claude(await start(service))).toEqual({ engine: 'claude', newAgents: idOf('work'), newAgentsHome: join(places(), 'work') })
      expect((await list(service)).newAgents).toBe(idOf('work'))
    })

    it('off: new agents start on the account in use, at its limit or not', async () => {
      const service = await two(false)
      await service.ask('accounts_sync', { at: now, cooldowns: [limit(X)] }, AWAY)
      expect(claude(await start(service))).toMatchObject({ newAgents: idOf('work') })
      expect((await list(service)).newAgents).toBe(idOf('work'))
    })

    it('on: a linked folder with its own history takes new agents, which have no conversation to bring (#6416)', async () => {
      const service = await two(true), own = join(places(), 'spare', 'projects')
      rmSync(own, { recursive: true, force: true })
      mkdirSync(own)
      await service.ask('accounts_sync', { at: now, cooldowns: [limit(X)] }, AWAY)
      expect(claude(await start(service))).toMatchObject({ newAgents: idOf('spare') })
    })

    it('on: new agents start on the next unpaused account when the one in use is at its limit (#5904)', async () => {
      await link('work'); await link('spare'); await link('third')
      people = { work: signedIn(X), spare: signedIn(Y), third: signedIn(W) }
      switchOn = true
      const service = started()
      await service.ask('accounts_update', { engine: 'claude', action: 'use', id: idOf('work') })
      await service.ask('accounts_update', { engine: 'claude', action: 'pause', id: idOf('spare'), paused: true })
      await service.ask('accounts_sync', { at: now, cooldowns: [limit(X)] }, AWAY)
      expect(claude(await start(service))).toEqual({ engine: 'claude', newAgents: idOf('third'), newAgentsHome: join(places(), 'third') })
    })

    it('on, with every account at its limit: the account in use', async () => {
      const service = await two(true)
      await service.ask('accounts_sync', { at: now, cooldowns: [limit(X), limit(Y)] }, AWAY)
      expect(claude(await start(service))).toMatchObject({ newAgents: idOf('work') })
      expect((await list(service)).newAgents).toBe(idOf('work'))
    })
  })

  it('is an error while the accounts cannot be read, never System default', async () => {
    const file = join(root, 'data', 'accounts.json')
    mkdirSync(file)
    const service = started()
    expect(await start(service)).toEqual({ error: 'INTERNAL' })
    rmSync(file, { recursive: true })
    expect(claude(await start(service))).toMatchObject({ newAgentsHome: null })
  })
})

describe('the account an agent is on', () => {
  const agent = (over: Partial<AgentView> = {}) => ({ agentId: 'a1', engine: 'claude', active: true, ...over }) as AgentView
  const on = (service: Service, agentId: unknown = 'a1', asker = HERE): Promise<Json> => service.ask('accounts_list', { agentId }, asker)
  const account = async (...saved: AgentView[]): Promise<Json> => on(started({ rows: async () => saved }))

  it('is the added one whose folder it runs in, by the id the list has, here and from another computer', async () => {
    await link('work'); await link('spare')
    const service = started({ rows: async () => [agent({ agentId: 'a0' }), agent({ claudeHome: join(places(), 'work') })] })
    const { accounts } = await list(service)
    for (const asker of [HERE, AWAY]) expect(await on(service, 'a1', asker)).toEqual({ agentId: 'a1', account: accounts.find((row: Json) => row.id === idOf('work')).id })
  })

  it("is System default, with its folder written out on the agent's row and with none there", async () => {
    await link('work'); folder('.claude'); folder('.codex')
    const none = { transcriptPath: join(home, '.claude', 'projects', 'p', 'one.jsonl') }
    expect(await account(agent({ engine: 'codex', codexHome: join(home, '.codex') }))).toEqual({ agentId: 'a1', account: idOf('codex default') })
    expect(await account(agent({ claudeHome: join(home, '.claude') }))).toEqual({ agentId: 'a1', account: idOf('claude default') })
    expect(await account(agent(none))).toEqual({ agentId: 'a1', account: idOf('claude default') })
  })

  it('is the same one by a link to its folder, added or the default', async () => {
    await link('work'); folder('.codex')
    symlinkSync(join(places(), 'work'), join(places(), 'to-work'), 'junction'); symlinkSync(join(home, '.codex'), join(home, 'to-codex'), 'junction')
    expect(await account(agent({ claudeHome: join(places(), 'to-work') }))).toEqual({ agentId: 'a1', account: idOf('work') })
    expect(await account(agent({ engine: 'codex', codexHome: join(home, 'to-codex') }))).toEqual({ agentId: 'a1', account: idOf('codex default') })
  })

  it.each<[string, Partial<AgentView>]>([
    ['a local or shared', { grid: { baseUrl: 'http://127.0.0.1:1', model: 'made-up' } }], ['an API', { gateway: 'ori' }],
  ])('is its own while it runs on %s model', async (_, model) => {
    await link('work')
    expect(await account(agent({ ...model, claudeHome: join(places(), 'work') }))).toEqual({ agentId: 'a1', account: idOf('work') })
  })

  it('is where it runs now, whatever was saved of it before, and the saved one once it has stopped', async () => {
    await link('work'); await link('spare')
    const before = agent({ claudeHome: join(places(), 'spare'), active: false })
    expect(await account(agent({ claudeHome: join(places(), 'work') }), before)).toEqual({ agentId: 'a1', account: idOf('work') })
    expect(await account(before)).toEqual({ agentId: 'a1', account: idOf('spare') })
  })

  // One started by hand in an added account has the same empty row: System default would be a guess.
  it.each<[AccountEngine, string, string]>([
    ['claude', 'work', 'work'], ['codex', '.codex', 'codex default'],
  ])('is not known yet of a new %s agent with neither a folder nor a conversation on its row, and is once it has the conversation', async (engine, its, name) => {
    await link('work'); folder(its)
    let row = agent({ engine, transcriptPath: null })
    const service = started({ rows: async () => [row] })
    await isUp(service)
    logged = []
    expect(await on(service)).toEqual({ error: 'NOT_KNOWN_YET' })
    expect(logged).toEqual([])
    row = agent({ engine, transcriptPath: join(its.startsWith('.') ? home : places(), its, engine === 'codex' ? 'sessions' : 'projects', 'one.jsonl') })
    expect(await on(service)).toEqual({ agentId: 'a1', account: idOf(name) })
  })

  it('is null in the folder of none of them, and for an engine that has no accounts', async () => {
    await link('work'); folder('.claude')
    for (const claudeHome of [folder('stranger'), join(places(), 'gone')]) expect(await account(agent({ claudeHome }))).toEqual({ agentId: 'a1', account: null, leaves: false })
    expect(await account(agent({ engine: 'opencode' }))).toEqual({ agentId: 'a1', account: null })
  })

  // Harness started with CLAUDE_CONFIG_DIR set, then without it (#6416): no account, and the apps offer a switch off it.
  it('is null in a folder that was System default, and says that it can be left where its conversation is System default\'s too', async () => {
    await link('work')
    const file = join('projects', '-work-app', 'one.jsonl'), old = folder('old')
    mkdirSync(dirname(join(folder('.claude'), file)), { recursive: true })
    writeFileSync(join(home, '.claude', file), '')
    symlinkSync(join(home, '.claude', 'projects'), join(old, 'projects'), 'junction')
    for (const claudeHome of [null, old]) {
      expect(await account(agent({ claudeHome, transcriptPath: join(old, file) }))).toEqual({ agentId: 'a1', account: null, leaves: true })
    }
  })

  it('can\'t be told while System default doesn\'t answer for the conversation of one in a folder on no list', async () => {
    await link('work')
    const old = folder('old'), file = join('projects', '-work-app', 'one.jsonl'), its = join(folder('.claude'), 'projects')
    mkdirSync(dirname(join(home, '.claude', file)), { recursive: true })
    writeFileSync(join(home, '.claude', file), '')
    symlinkSync(its, join(old, 'projects'), 'junction')
    const service = started({ rows: async () => [agent({ claudeHome: old, transcriptPath: join(old, file) })] })
    await isUp(service)
    silentDisk.path = its
    try { expect(await on(service)).toEqual({ error: 'NOT_ANSWERING' }) } finally { await answers() }
    expect(await on(service)).toEqual({ agentId: 'a1', account: null, leaves: true })
  })

  it('of no such agent is not found, and an id that is no text is no request', async () => {
    const service = started({ rows: async () => [agent()] })
    expect(await on(service, 'a2')).toEqual({ error: 'NOT_FOUND' })
    for (const agentId of ['', 1, null, true, ['a1'], {}]) expect(await on(service, agentId), JSON.stringify(agentId)).toEqual({ error: 'INVALID_REQUEST' })
  })

  it('is told by nobody but their own people', async () => {
    await link('work')
    const service = started({ rows: async () => [agent({ claudeHome: join(places(), 'work') })] })
    for (const asker of [{ local: false, owner: false, guest: 'kim@example.invalid' }, { local: false, owner: true }]) expect(await on(service, 'a1', asker)).toEqual({ error: 'OWNER_REQUIRED' })
  })

  it("can't be told while its folder doesn't answer, which is waited for no longer than any other, and is once it does", async () => {
    await link('work'); symlinkSync(join(places(), 'work'), join(places(), 'to-work'), 'junction')
    const service = started({ rows: async () => [agent({ claudeHome: join(places(), 'to-work') }), agent({ agentId: 'a2', claudeHome: folder('.claude') })] })
    await isUp(service)
    logged = []
    silentDisk.path = join(places(), 'work')
    try {
      expect(await on(service)).toEqual({ error: 'NOT_ANSWERING' })
      expect(await on(service, 'a2')).toEqual({ agentId: 'a2', account: idOf('claude default') })
    } finally { await answers() }
    // The start's look at each account's history can meet that disk too, at its own time (folders.ts). That it was given up on
    // is another line, of whichever asked it.
    expect(logged.filter((line) => !line.includes(' setup ') && !line.includes('disk given up on'))).toEqual(["[accounts] an agent's account not told · ETIMEDOUT"])
    expect(await on(service)).toEqual({ agentId: 'a1', account: idOf('work') })
  }, 15_000)

  it('is answered with no engine started and no sign-in, usage or other computer asked', async () => {
    await link('work')
    other.answer = holds([there(X)])
    const read = vi.fn(async () => null), look = vi.fn(CORE.look)
    const service = started({ rows: async () => [agent({ claudeHome: join(places(), 'work') })], door: { ...CORE, look, usage: read, endSignIn: vi.fn(), signInStands: vi.fn() } })
    await isUp(service)
    read.mockClear(); other.sent = []; asked = []; real.status = 0; now += 2 * MINUTE
    expect(await on(service)).toEqual({ agentId: 'a1', account: idOf('work') })
    expect([asked, other.sent, read.mock.calls, look.mock.calls, real.status]).toEqual([[], [], [], [], 0])
  })
})

describe('what the other computers hold', () => {
  it('an account signed in there alone is a row of its own, over a restart with that computer off, until it says otherwise', async () => {
    other.answer = holds([there(X), there(Y)], record(X, 'Work'), record(Y, null, { number: { value: 3, at: 200 } }))
    const rowsThere = [{ key: X, number: 2, name: 'Work', computers: ['studio'] }, { key: Y, number: 3, name: null, computers: ['studio'] }]
    expect((await list(started())).notHere).toEqual(rowsThere)
    other.answer = null
    const service = started()
    expect((await list(service)).notHere).toEqual(rowsThere)
    other.answer = holds([there(Y)], record(X, 'Work'))
    now += 2 * MINUTE
    expect((await list(service)).notHere.map((row: Json) => row.key)).toEqual([Y])
  })

  it('once the person signs in to it here it is one row, with its name and number, also signed out again', async () => {
    await link('new')
    other.answer = holds([there(X)], record(X, 'Work'))
    const service = started()
    expect((await list(service)).notHere).toHaveLength(1)
    for (const identity of [signedIn(X), { state: 'out' } as const]) {
      people = { new: identity }
      const engine = await list(service, { refresh: idOf('new') })
      expect([rows(engine, 'key', 'name', 'number')[1], engine.notHere]).toEqual([[X, 'Work', 2], []])
    }
  })

  it('one the person paused says paused: true, and the field is left out otherwise (#5904)', async () => {
    other.answer = holds([there(X), there(Y)], record(X, 'Work', { paused: { value: true, at: 200 } }), record(Y, null))
    expect((await list(started())).notHere).toEqual([
      { key: X, number: 1, name: 'Work', paused: true, computers: ['studio'] }, { key: Y, number: 2, name: null, computers: ['studio'] },
    ])
  })

  it('one that was never added anywhere has no name to ask for, so no row', async () => {
    other.answer = holds([there(W)])
    expect((await list(started())).notHere).toEqual([])
  })

  it("shows each window's newest reading, whichever computer took it, and a limit read there", async () => {
    await link('work')
    people = { work: signedIn(X) }
    usage = { work: { key: X, windows: [read(40, NOW - 5 * MINUTE), read(61, NOW, { window: 'seven_day' })] } }
    other.answer = holds([there(X, read(100, NOW), read(60, NOW - MINUTE, { window: 'seven_day' }))])
    const service = started()
    expect(rows(await list(service), 'usage', 'limitedUntil')[1]).toEqual([[read(100), read(61, NOW, { window: 'seven_day' })], NOW + 5 * HOUR])
    now += 2 * MINUTE
    usage = { work: { key: X, windows: [read(3, now)] } }
    expect(rows(await list(service), 'limitedUntil')[1]).toEqual([null])
    await vi.waitFor(() => expect(other.sent.at(-1)?.cooldowns).toEqual([expect.objectContaining({ key: X, ended: now })]))
  })

  it('is asked for by a list that is over a minute old alone, also where no account is added', async () => {
    other.answer = holds([])
    const service = started()
    await isUp(service)
    expect(other.sent).toEqual([])
    await list(service)
    now += MINUTE - 1
    await list(service)
    expect(other.sent).toHaveLength(1)
    now += 1
    await list(service)
    expect(other.sent).toEqual([{}, {}])
  })

  it('is asked for as the service starts where an account is added', async () => {
    await link('work')
    other.answer = holds([], record(X, 'Work'))
    started()
    await vi.waitFor(() => expect(other.sent).toEqual([{}]))
  })

  it('is asked for at the start no sooner than the core takes requests', async () => {
    await link('work')
    other.answer = holds([])
    let connect = (): void => {}
    await isUp(started({ connected: new Promise((resolve) => { connect = resolve }) }))
    expect(other.sent).toEqual([])
    connect()
    await vi.waitFor(() => expect(other.sent).toEqual([{}]))
  })

  it('has the name changed there since in a list 2 minutes later, and waits 1 s at most for one that does not answer', async () => {
    await link('work')
    people = { work: signedIn(X) }
    other.answer = holds([], record(X, 'Work'))
    const service = started()
    expect(rows(await list(service), 'name')[1]).toEqual(['Work'])
    now += 2 * MINUTE
    other.answer = holds([], record(X, 'Office', { name: { value: 'Office', at: 2 } }))
    expect(rows(await list(service), 'name')[1]).toEqual(['Office'])
    now += 2 * MINUTE
    other.answer = () => new Promise(() => {})
    const before = performance.now()
    expect(rows(await list(service), 'name')[1]).toEqual(['Office'])
    expect(performance.now() - before).toBeGreaterThan(900)
    expect(performance.now() - before).toBeLessThan(3_000)
  })

  it('is answered from what is known here, with no engine asked', async () => {
    await link('work')
    people = { 'claude default': signedIn(W), work: signedIn(X) }
    usage = { work: { key: X, windows: [read(40)] } }
    await list(started())
    asked = []
    const service = started()
    // Not read since it started: whose the folders were is kept, and what was read of them is not.
    expect((await service.ask('accounts_sync', {}, AWAY)).accounts).toEqual([there(W), there(X)])
    expect(asked).toEqual([])
    people = { work: signedIn(X) }
    await list(service)
    expect((await service.ask('accounts_sync', {}, AWAY)).accounts).toEqual([there(X, read(40))])
  })
})

describe('its own parts', () => {
  it("read an account's settings with the shell's environment, where there are any, and ask a linked computer over the daemon's line", async () => {
    await link('key'); await link('none')
    writeFileSync(join(places(), 'key', 'settings.json'), '\uFEFF{"apiKeyHelper":"/made/up"}')
    writeFileSync(join(ofHome('shell'), 'settings.json'), '{"apiKeyHelper":"/made/up"}')
    writeFileSync(join(ofHome('codex'), 'config.toml'), 'model_provider = "made-up"')
    real.shell = { CLAUDE_CONFIG_DIR: join(home, 'shell'), CODEX_HOME: join(home, 'codex') }
    const requests = startAccounts(fakeCore({ dataDir: join(root, 'data'), daemon: { machineId: () => '' } }), { codexUpdate: NO_UPDATE,
      home, now: () => now,
    })
    const answer = await requests.accounts_list!({}, HERE) as Json
    expect(answer.engines.map((engine: Json) => rows(engine, 'state').flat())).toEqual([['apiKey', 'apiKey', 'out'], ['apiKey']])
    expect(real.status).toBe(1)
    expect(real.asked).toContain('studio accounts_sync')
  })

  it("count a status run of System default's Codex that Harness ended, by name alone (#5995)", async () => {
    codexEndedByHarness()
    real.shell = { CLAUDE_CONFIG_DIR: ofHome('claude'), CODEX_HOME: ofHome('codex') }
    const count = vi.fn()
    const requests = startAccounts(fakeCore({ dataDir: join(root, 'data'), daemon: { machineId: () => '' }, count }), { codexUpdate: NO_UPDATE, home, now: () => now })
    const answer = await requests.accounts_list!({}, HERE) as Json
    expect(rows(answer.engines[1], 'state')).toEqual([['out']])
    expect(count.mock.calls).toEqual([['account_status_codex_ended_by_harness']])
  })

  it("write the automatic setting through this computer's daemon, and say why it was not", async () => {
    real.settingPorts = []
    const requests = startAccounts(fakeCore({ dataDir: join(root, 'data'), daemon: { machineId: () => '' } }), { codexUpdate: NO_UPDATE,
      home, now: () => now, identities: { read: async () => ({ state: 'out' }) },
    })
    expect(await requests.accounts_update!({ action: 'automatic', enabled: true }, HERE)).toEqual({ error: 'NOT_WRITTEN', message: 'not here' })
    expect(real.settingPorts).toEqual([expect.any(Number)])
  })

  it("ask this computer's daemon for the automatic setting at a limit, and not before", async () => {
    real.settingPorts = []
    const requests = startAccounts(fakeCore({ dataDir: join(root, 'data'), daemon: { machineId: () => '' } }), { codexUpdate: NO_UPDATE,
      home, now: () => now, identities: { read: async () => ({ state: 'out' }) },
    })
    await requests.accounts_list!({}, HERE)
    expect(real.settingPorts).toEqual([])
    const limit = { engine: 'claude', key: X, window: 'five_hour', until: now + HOUR, hitAt: now }
    await requests.accounts_sync!({ at: now, cooldowns: [limit] }, AWAY)
    await vi.waitFor(() => { expect(real.settingPorts).toHaveLength(1) })
    expect(real.settingPorts[0]).toEqual(expect.any(Number))
  })

  it("take System default's folder from the shell's environment: one linked too is listed once", async () => {
    await link('work'); await link('mine')
    real.shell = { CLAUDE_CONFIG_DIR: join(places(), 'work') }
    const requests = startAccounts(fakeCore({ dataDir: join(root, 'data'), daemon: { machineId: () => '' } }), { codexUpdate: NO_UPDATE, home, identities: { read: async () => ({ state: 'out' }) } })
    expect(rows(claude(await requests.accounts_list!({}, HERE) as Json), 'id')).toEqual([[idOf('claude default')], [idOf('mine')]])
  })

  it('that has settings no one can read is unknown, and no engine is asked', async () => {
    await link('broken')
    for (const at of [folder('broken'), ofHome('shell')]) writeFileSync(join(at, 'settings.json'), Buffer.from([0xff, 0xfe, 0x7b]))
    real.shell = { CLAUDE_CONFIG_DIR: join(home, 'shell'), CODEX_HOME: join(home, 'codex') }
    real.status = 0
    mkdirSync(join(home, 'codex')); writeFileSync(join(home, 'codex', 'config.toml'), 'model_provider = "made-up"')
    const requests = startAccounts(fakeCore({ dataDir: join(root, 'data'), daemon: { machineId: () => '' } }), { codexUpdate: NO_UPDATE, home })
    expect(rows(claude(await requests.accounts_list!({}, HERE) as Json), 'state')).toEqual([['unknown'], ['unknown']])
    expect(real.status).toBe(0)
  })
})

describe('a change', () => {
  const update = (service: Service, payload: Json, asker?: Asker) => service.ask('accounts_update', { engine: 'claude', ...payload }, asker)

  it.each([['here', HERE], ['from another computer', AWAY]])('of a name or the order asked %s answers the list and goes to the others, and one heard does not', async (_, asker) => {
    await link('a'); await link('b')
    people = { a: signedIn(X), b: signedIn(Y) }
    other.answer = holds([], record(W, 'Heard'))
    const service = started()
    await list(service)
    await vi.waitFor(() => expect(other.sent.flatMap((each) => each.shared ?? []).map((each) => each.key)).toEqual([X, Y]))
    other.sent = []; asked = []
    const named = await update(service, { action: 'rename', id: idOf('a'), name: ' Work ' }, asker)
    expect(rows(claude(named), 'name', 'email')).toEqual([[null, null], ['Work', 'ada@example.invalid'], [null, 'ada@example.invalid']])
    const moved = await update(service, { action: 'order', ids: [idOf('b'), idOf('a')] }, asker)
    expect(rows(claude(moved), 'id')).toEqual([[idOf('claude default')], [idOf('b')], [idOf('a')]])
    expect(asked).toEqual([])
    await vi.waitFor(() => expect(new Set(other.sent.flatMap((each) => each.shared ?? []).map((each) => each.key))).toEqual(new Set([X, Y])))
    // The order can go with it: a change made while the list's own send is under way waits for the next round (exchange.ts).
    expect(other.sent[0].shared).toContainEqual(expect.objectContaining({ key: X, name: { value: 'Work', at: expect.any(Number) } }))
  })

  it('of the account in use is where new agents start', async () => {
    await link('a')
    const answer = claude(await update(started(), { action: 'use', id: idOf('a') }))
    expect([answer.newAgents, ...rows(answer, 'inUse')]).toEqual([idOf('a'), [false], [true]])
  })

  describe('a Pause', () => {
    const sent = () => other.sent.flatMap((each) => each.shared ?? [])

    it('the list says paused: true, and after Resume the field is left out; each goes to the others', async () => {
      await link('a'); await link('b')
      people = { a: signedIn(X), b: signedIn(Y) }
      other.answer = holds([])
      const service = started()
      await list(service)
      await vi.waitFor(() => expect(sent().map((each) => each.key)).toEqual([X, Y]))
      other.sent = []
      const paused = claude(await update(service, { action: 'pause', id: idOf('a'), paused: true }))
      expect(rows(paused, 'id', 'paused')).toEqual([[idOf('claude default'), undefined], [idOf('a'), true], [idOf('b'), undefined]])
      expect(rows(await list(service), 'id', 'paused')).toEqual(rows(paused, 'id', 'paused'))
      await vi.waitFor(() => expect(sent()).toContainEqual(expect.objectContaining({ key: X, paused: { value: true, at: NOW } })))
      now += MINUTE
      const resumed = claude(await update(service, { action: 'pause', id: idOf('a'), paused: false }))
      expect(resumed.accounts.map((row: Json) => 'paused' in row)).toEqual([false, false, false])
      await vi.waitFor(() => expect(sent()).toContainEqual(expect.objectContaining({ key: X, paused: { value: false, at: NOW + MINUTE } })))
    })

    it('of an account signed out is of the account its row still shows', async () => {
      await link('a')
      people = { a: signedIn(X) }
      const service = started()
      await list(service)
      people = { a: { state: 'out' } }
      await list(service)
      expect(rows(claude(await update(service, { action: 'pause', id: idOf('a'), paused: true })), 'key', 'state', 'paused')).toEqual([
        [null, 'out', undefined], [X, 'out', true],
      ])
    })

    it('of System default signed in, with no record, makes its record', async () => {
      people = { 'claude default': signedIn(W) }
      other.answer = holds([])
      const service = started()
      await list(service)
      const answer = claude(await update(service, { action: 'pause', id: idOf('claude default'), paused: true }))
      expect(rows(answer, 'id', 'key', 'number', 'paused')).toEqual([[idOf('claude default'), W, null, true]])
      await vi.waitFor(() => expect(sent()).toContainEqual({
        engine: 'claude', key: W, place: { value: expect.any(Number), at: 0 }, number: { value: 1, at: NOW }, paused: { value: true, at: NOW },
      }))
    })

    it('of a folder nobody signed in to is no request', async () => {
      await link('a')
      const service = started()
      await list(service)
      expect(await update(service, { action: 'pause', id: idOf('a'), paused: true })).toEqual({ error: 'INVALID_REQUEST' })
    })
  })

  it.each([
    [{ engine: 'gemini', action: 'dismiss' }, 'INVALID_REQUEST'], [{ action: 'paint' }, 'INVALID_REQUEST'], [{ action: 'order' }, 'INVALID_REQUEST'],
    [{ action: 'order', ids: [1] }, 'INVALID_REQUEST'], [{ action: 'order', ids: ['x', 'x'] }, 'INVALID_REQUEST'], [{ action: 'order', ids: ['x'] }, 'NOT_FOUND'],
    [{ action: 'rename', name: 'Work' }, 'INVALID_REQUEST'], [{ action: 'rename', id: 'x' }, 'INVALID_REQUEST'], [{ action: 'rename', id: 'x', name: 'n'.repeat(400) }, 'INVALID_REQUEST'],
    [{ action: 'rename', id: 'x', name: null }, 'NOT_FOUND'], [{ action: 'use' }, 'INVALID_REQUEST'], [{ action: 'use', id: 'x' }, 'NOT_FOUND'],
    [{ action: 'pause', paused: true }, 'INVALID_REQUEST'], [{ action: 'pause', id: 'x' }, 'INVALID_REQUEST'],
    [{ action: 'pause', id: 'x', paused: 'yes' }, 'INVALID_REQUEST'], [{ action: 'pause', id: 'x', paused: true }, 'NOT_FOUND'],
  ])('%j is %s', async (payload, error) => {
    expect(await update(started(), payload)).toEqual({ error })
  })
})

describe('an account', () => {
  const agent = (agentId: string, over: Partial<AgentView> = {}) => ({ agentId, engine: 'claude', ...over }) as AgentView

  it.each([['here', HERE], ['from another computer', AWAY]])('is added, listed and removed %s', async (_, asker) => {
    const service = started()
    const { account } = await service.ask('accounts_add', { engine: 'claude', creationId: 'c1' }, asker)
    expect(account).toMatchObject({ home: join(places(), '1'), made: true })
    people['1'] = signedIn(W)
    await service.ask('accounts_list', { refresh: account.id }, asker)
    // `made`: the Desktop's Remove says its folder is deleted, where a person's own stays.
    expect(rows(claude(await service.ask('accounts_list', {}, asker)), 'id', 'made')).toEqual([[idOf('claude default'), false], [account.id, true]])
    // A folder of the person's, as an earlier release linked it, until the start's walk takes it off the list.
    const mine = ofHome('mine')
    await linkClaudeProfile(mine)
    expect(rows(claude(await service.ask('accounts_list', {}, asker)), 'id', 'made')[2]).toEqual([profileId('claude', mine), false])
    await unlinkClaudeProfile(mine)
    // Its sign-out is folders.spec's: here its folder is gone, which wants none.
    rmSync(account.home, { recursive: true })
    expect(await service.ask('accounts_remove', { id: account.id }, asker)).toEqual({ ok: true })
    expect(rows(claude(await service.ask('accounts_list', {}, asker)), 'id')).toHaveLength(1)
  })

  // An account is one Harness makes, by a sign-in (#5844). An older Desktop can still name a folder: it is told so.
  it("in a folder of the person's is refused: nothing is added, and nothing is written there", async () => {
    const path = ofHome('mine'), service = started()
    expect(await service.ask('accounts_add', { engine: 'claude', path })).toEqual({ error: 'FOLDER_REFUSED' })
    expect(await service.ask('accounts_add', { engine: 'codex', creationId: 'c1', path })).toEqual({ error: 'FOLDER_REFUSED' })
    expect([rows(claude(await service.ask('accounts_list')), 'id'), readdirSync(path)]).toEqual([[[idOf('claude default')]], []])
  })

  it('in a new folder is the same one when asked for twice', async () => {
    const service = started()
    const [first, second] = [await service.ask('accounts_add', { engine: 'claude', creationId: 'c1' }), await service.ask('accounts_add', { engine: 'claude', creationId: 'c1' })]
    expect(first.account).toMatchObject({ made: true, engine: 'claude' })
    expect(second).toEqual(first)
  })

  describe('being added', () => {
    const adds = async (service: Service, creationId = 'c1'): Promise<Account> => {
      const answer = await service.ask('accounts_add', { engine: 'claude', creationId })
      if (!answer.account) throw new Error(`accounts_add gave no account: ${JSON.stringify(answer)}`)
      return answer.account
    }
    /** What the end of a sign-in into [folder] is told: whether it is refused. Asked as the service's own, as what it does
     *  after its case is none of the next one's. */
    const isRefused = (folder: string): Promise<boolean> => serving.run(own, () => isAnothers()!(folder))
    const made = () => existsSync(harnessPath('claude-profiles', home)) ? readdirSync(harnessPath('claude-profiles', home)) : []
    /** As a store read afresh says. */
    const isKnown = async (id: string): Promise<boolean> => {
      const fresh = createAccountStore(join(root, 'data'), { now: Date.now, home, env: async () => ({}) })
      await fresh.look()
      return fresh.list('claude').some((each) => each.id === id)
    }

    it('is in no list until its sign-in ended well', async () => {
      const service = started(), { id } = await adds(service)
      stands = 'running'
      expect(rows(await list(service), 'id')).toEqual([[idOf('claude default')]])
      // Its login is there before the end of its sign-in has said whether it is kept (#6013).
      people['1'] = signedIn(W)
      expect(rows(await list(service, { refresh: id }), 'id')).toEqual([[idOf('claude default')]])
      stands = 'done'
      expect(rows(await list(service, { refresh: id }), 'id', 'number', 'state')).toContainEqual([id, 1, 'in'])
      // Signed out later, it is an account to sign in to again.
      people['1'] = { state: 'out' }
      expect(rows(await list(service, { refresh: id }), 'id', 'state')).toContainEqual([id, 'out'])
    })

    // With a key in the shell, or a keychain that is locked, the engine doesn't say that its sign-in is there.
    it('whose sign-in ended well is listed whatever its engine says', async () => {
      const service = started(), { id, home: folder } = await adds(service)
      isAdded(folder!)
      expect(rows(await list(service), 'id', 'state')).toContainEqual([id, 'out'])
    })

    it('refused when there are 32 already: nothing is being added', async () => {
      for (let i = 0; i < 32; i++) await link(`of-${i}`)
      const before = made()
      expect(await started().ask('accounts_add', { engine: 'claude', creationId: 'c1' })).toEqual({ error: 'TOO_MANY' })
      expect(made()).toEqual(before)
    })

    // Two added accounts of one login leave a switch between them nowhere to go: a second one is not kept (#5899).
    it.each<[string, Record<string, Identity>, Identity, boolean]>([
      ['another added account has', { work: signedIn(X) }, signedIn(X), true],
      ['System default has', { 'claude default': signedIn(X), work: signedIn(Y) }, signedIn(X), false],
      ['nobody else has', { work: signedIn(Y) }, signedIn(X), false],
      ["can't be read", { work: signedIn(X) }, { state: 'unknown' }, false],
      ['an added account that was signed out has', { work: { state: 'out' } }, signedIn(X), false],
    ])('whose sign-in is a login %s is refused and goes only when another added account has it', async (_, others, its, refused) => {
      await link('work')
      people = { ...others }
      const service = started()
      await list(service)
      const { id, home: folder } = await adds(service)
      people['1'] = its
      // Its sign-out is folders.spec's: here its folder is gone, which wants none.
      rmSync(folder!, { recursive: true })
      expect(await isRefused(folder!)).toBe(refused)
      await vi.waitFor(async () => expect(await isKnown(id)).toBe(!refused))
    })

    // Whatever was read before it: a second account of one login is never kept (#6013).
    describe('whose login another added account has', () => {
      /** One being added beside `work`, both signed in as X, its folder gone, as above. */
      async function twin(service: Service): Promise<{ id: string; folder: string }> {
        const { id, home: folder } = await adds(service)
        people['1'] = signedIn(X)
        rmSync(folder!, { recursive: true })
        return { id, folder: folder! }
      }
      /** With these it is not signed out, and no engine is asked to. [endSignIn] is a sign-out's first step. */
      const notSignedOut = (endSignIn: CoreDoor['endSignIn']): Partial<AccountsDeps> => ({ shellAnswers: async () => false, door: {
        ...CORE, usage: async () => null, signInStands: async () => stands, endSignIn,
      } })
      /** On Windows what is refused is tried again (lib/secureState.ts, accounts/files.ts `onceFree`), here for all the tries, which
       *  is about all of `waitFor`'s own second. The rest is for a busy computer. */
      const RETRIED = { timeout: 5 * RENAME_TRIES * RENAME_WAIT_MS }
      /** A service as on [platform]: read as it starts, and only then set, so that this computer's paths and disk stay its own. */
      function startedOn(platform: NodeJS.Platform, over: Partial<AccountsDeps>): Service {
        const real = Object.getOwnPropertyDescriptor(process, 'platform')!
        Object.defineProperty(process, 'platform', { ...real, value: platform })
        try { return started(over) } finally { Object.defineProperty(process, 'platform', real) }
      }
      /** One whose logins are each a file in its folder, of the person it names. Of nobody ('?'), its engine says nothing. */
      const withLogins = (on: NodeJS.Platform, over: Partial<AccountsDeps> = {}): Service => startedOn(on, { identities: createIdentities({
        env: async () => ({}), readText: async () => null, run: async (_engine, _args, env) => {
          const file = join(env.CLAUDE_CONFIG_DIR ?? root, 'login.json'), who = existsSync(file) ? readFileSync(file, 'utf8') : null
          return who === '?' ? { code: 1, stdout: '' } : { code: 0, stdout: JSON.stringify(who
            ? { loggedIn: true, authMethod: 'claude.ai', email: `${who}@example.invalid`, orgId: 'org-1' } : { loggedIn: false }) }
        }, codex: async () => { throw new Error('no Codex is asked here') } }), ...over })
      const signsIn = (folder: string, who: string): void => { writeFileSync(join(folder, 'login.json'), who) }
      beforeEach(async () => { await link('work'); people = { work: signedIn(X) } })

      it('is refused also when a list read it as its sign-in ran, and goes though that one is not over yet', async () => {
        const service = started()
        await list(service)
        const { id, folder } = await twin(service)
        stands = 'running'
        expect(rows(await list(service), 'id')).toEqual([[idOf('claude default')], [idOf('work')]])
        expect(await isRefused(folder)).toBe(true)
        await vi.waitFor(async () => expect(await isKnown(id)).toBe(false), RETRIED)
      })

      // As when Harness was closed in the middle of it. Only the end of a sign-in takes a folder away: an agent may work in
      // this one by now.
      it.each<SignInStands>(['none', 'ended', 'left', 'done'])('is kept by the lists that find it, its last sign-in %s, and nothing in it is touched', async (how) => {
        const endSignIn = vi.fn(async () => {}), service = started(notSignedOut(endSignIn))
        await list(service)
        const { id, home: folder } = await adds(service), file = join(folder!, 'session.jsonl')
        writeFileSync(file, 'kept')
        people['1'] = signedIn(X)
        stands = how
        asked = []
        for (let i = 0; i < 3; i++) expect(rows(await list(service), 'id', 'state')).toContainEqual([id, 'in'])
        expect(asked.filter(([name]) => name === '1')).toHaveLength(3)
        expect([readFileSync(file, 'utf8'), existsSync(join(folder!, ADDING)), endSignIn.mock.calls]).toEqual(['kept', false, []])
      })

      it('and is signed in to with another login before it is taken away: it is kept with all in it', async () => {
        let go!: () => void, isWaiting = false, isArmed = false
        const gate = new Promise<void>((resolve) => { go = resolve })
        const service = withLogins('linux', { shellAnswers: async () => { if (isArmed) { isWaiting = true; await gate } return true } })
        signsIn(join(places(), 'work'), 'ada')
        await list(service)
        const { id, home: folder } = await adds(service)
        signsIn(folder!, 'ada')
        isArmed = true
        expect(await isRefused(folder!)).toBe(true)
        await vi.waitFor(() => expect(isWaiting).toBe(true), RETRIED)
        signsIn(folder!, 'bob')
        expect(await isRefused(folder!)).toBe(false)
        isAdded(folder!)
        stands = 'done'
        go()
        await vi.waitFor(() => expect(logged).toContain('[accounts] claude folder not taken away · somebody signed in'), RETRIED)
        expect(readFileSync(join(folder!, 'login.json'), 'utf8')).toBe('bob')
        expect(rows(await list(service, { refresh: id }), 'id', 'state')).toContainEqual([id, 'in'])
      })

      it('is refused also when nobody had read the other', async () => {
        const { folder } = await twin(started())
        expect(await isRefused(folder)).toBe(true)
      })

      it('is refused also when the other could not be read before: it is asked afresh', async () => {
        people.work = { state: 'unknown' }
        await link('gone')
        const service = started()
        await list(service)
        const { folder } = await twin(service)
        people.work = signedIn(X)
        rmSync(join(places(), 'gone'), { recursive: true })
        asked = []
        expect(await isRefused(folder)).toBe(true)
        expect(asked).toEqual([['1', true], ['work', true]])
      })

      it('is refused also when the other was signed out as it was last read, and is signed in again', async () => {
        const service = started()
        await list(service)
        people.work = { state: 'out' }
        await list(service)
        const { folder } = await twin(service)
        people.work = signedIn(X)
        asked = []
        expect(await isRefused(folder)).toBe(true)
        expect(asked).toEqual([['1', true], ['work', true]])
      })

      // Off a Mac, Claude Code's sign-in goes with its folder. The next one is made at another place, and only a folder of the
      // person's is put at that one: who was read there a minute ago is not who is in it.
      it('is refused again, and is in no list before its sign-in, when it is added again at once; a folder linked at its place is nobody\'s yet', async () => {
        /** The folders somebody is signed in to, all by one login. */
        const logins = new Set(['work'])
        const service = startedOn('linux', { identities: createIdentities({ env: async () => ({}), readText: async () => null, run: async (_engine, _args, env) => ({
          code: 0, stdout: JSON.stringify(logins.has(basename(env.CLAUDE_CONFIG_DIR ?? ''))
            ? { loggedIn: true, authMethod: 'claude.ai', email: 'ada@example.invalid', orgId: 'org-1' } : { loggedIn: false }),
        }), codex: async () => { throw new Error('no Codex is asked here') } }) })
        await list(service)
        const first = await adds(service)
        logins.add('1')
        stands = 'ended'
        expect(await isRefused(first.home!)).toBe(true)
        await vi.waitFor(() => expect(made()).toEqual(['work']))
        logins.delete('1')
        const second = await adds(service, 'c2')
        expect(basename(second.home!)).toBe('2')
        expect(rows(await list(service), 'id')).toEqual([[idOf('claude default')], [idOf('work')]])
        logins.add('2')
        expect(await isRefused(second.home!)).toBe(true)
        mkdirSync(first.home!)
        expect(await service.ask('claude_profile_link', { path: first.home! })).toHaveProperty('profile')
        expect(rows(await list(service), 'id', 'state')).toContainEqual([first.id, 'out'])
      })

      // Off a Mac its login is a file in its folder. On Windows a file another process has open can't be removed.
      describe.each<NodeJS.Platform>(['linux', 'win32'])('on %s, its folder only half taken away', (on) => {
        const service = (door?: AccountsDeps['door']): Service => withLogins(on, door ? { door } : {})
        beforeEach(() => { signsIn(join(places(), 'work'), 'ada') })

        // The two last steps of the walk: its login is gone by then.
        it.each([
          ['the mark in it', (folder: string) => `unlink ${join(folder, ADDING)}`],
          ['the folder itself', (folder: string) => `rmdir ${folder}`],
        ])('as %s is held: it is in no list, is still being added, and goes once it can', async (_, what) => {
          const here = service()
          await list(here)
          const { home: folder } = await adds(here)
          signsIn(folder!, 'ada')
          silentDisk.held = { [what(folder!)]: 'EBUSY' }
          stands = 'ended'
          expect(await isRefused(folder!)).toBe(true)
          await vi.waitFor(() => expect(logged).toContain('[accounts] claude folder not taken away · EBUSY'), RETRIED)
          for (let i = 0; i < 2; i++) expect(rows(await list(here), 'id')).toEqual([[idOf('claude default')], [idOf('work')]])
          expect(readdirSync(folder!)).toEqual([ADDING])
          expect(logged.filter((line) => line.includes('not marked again'))).toEqual([])
          silentDisk.held = {}
          // As accounts/adding.ts asks for it again.
          stands = 'left'
          signInOver(folder!, false, 'claude')
          await vi.waitFor(() => expect(made()).toEqual(['work']), RETRIED)
        })

        // The list took it for signed in while its login was there, and hears how its sign-in stands only once the removal failed.
        it('as a list that began before is still asking: it is in that list neither, and is still being added', async () => {
          let ends!: () => void, answer: (() => void) | undefined, isHeld = false
          const ending = new Promise<void>((resolve) => { ends = resolve })
          const here = service({ ...notSignedOut(() => ending).door!, signInStands: async () => {
            if (isHeld) await new Promise<void>((resolve) => { answer = resolve })
            return stands
          } })
          await list(here)
          const { home: folder } = await adds(here)
          signsIn(folder!, 'ada')
          silentDisk.held = { [`rmdir ${folder!}`]: 'EBUSY' }
          stands = 'ended'
          expect(await isRefused(folder!)).toBe(true)
          isHeld = true
          const listing = list(here)
          await vi.waitFor(() => expect(answer).toBeDefined())
          ends()
          await vi.waitFor(() => expect(logged).toContain('[accounts] claude folder not taken away · EBUSY'), RETRIED)
          isHeld = false
          answer!()
          for (const listed of [await listing, await list(here)]) expect(rows(listed, 'id')).toEqual([[idOf('claude default')], [idOf('work')]])
          expect(readdirSync(folder!)).toEqual([ADDING])
        })
      })

      // As Windows refuses while a file in it is open. The person was told that it is not kept, so no list has it meanwhile.
      describe('and whose folder can not go', () => {
        const onlyWork = (): string[][] => [[idOf('claude default')], [idOf('work')]]
        /** How often it was tried, and refused. */
        const tries = (): number => logged.filter((line) => line === '[accounts] claude folder not taken away · EPERM').length
        /** One signed in to as `work` is, refused, its folder held where it is. */
        async function held(here: Service, what = (folder: string) => `rename ${folder}`): Promise<{ id: string; folder: string }> {
          await list(here)
          const { id, home } = await adds(here), folder = home!
          signsIn(folder, 'ada')
          silentDisk.held = { [what(folder)]: 'EPERM' }
          stands = 'ended'
          expect(await isRefused(folder)).toBe(true)
          await vi.waitFor(() => expect(tries()).toBe(1), RETRIED)
          return { id, folder }
        }
        /** Has it asked for again now, as accounts/adding.ts does each 5 minutes. */
        const again = (folder: string): void => {
          stands = 'left'
          signInOver(folder, false, 'claude')
        }
        beforeEach(() => { signsIn(join(places(), 'work'), 'ada') })

        describe.each<NodeJS.Platform>(['linux', 'win32'])('on %s', (on) => {
          it.each<[string, (folder: string) => string]>([
            ['it can not be moved', (folder) => `rename ${folder}`],
            ['its login can not be removed', (folder) => `unlink ${join(folder, 'login.json')}`],
          ])('as %s: it is in no list, is still being added, and goes once it can', async (_, what) => {
            const here = withLogins(on), { id, folder } = await held(here, what)
            for (let i = 0; i < 3; i++) expect(rows(await list(here, { refresh: id }), 'id')).toEqual(onlyWork())
            expect([ADDING, 'login.json'].map((name) => existsSync(join(folder, name)))).toEqual([true, true])
            again(folder)
            await vi.waitFor(() => expect(tries()).toBe(2), RETRIED)
            expect(rows(await list(here), 'id')).toEqual(onlyWork())
            silentDisk.held = {}
            again(folder)
            await vi.waitFor(async () => expect([made(), await isKnown(id)]).toEqual([['work'], false]), RETRIED)
            // Signed out and taken as a twin, not as one nobody signed in to.
            await vi.waitFor(() => expect(logged).toContain('[accounts] claude folder taken away · already added'), RETRIED)
            expect(rows(await list(here), 'id')).toEqual(onlyWork())
          })
        })

        it('is tried once each 5 minutes, with a line in the log, not while a sign-in into it runs, and by no list', async () => {
          vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
          let looks = 0
          const endSignIn = vi.fn(async () => {})
          const here = withLogins('linux', { door: { ...notSignedOut(endSignIn).door!, signInStands: async () => { looks++; return stands } } })
          const { folder } = await held(here), calls = endSignIn.mock.calls.length, lines = logged.length
          /** The time it is next looked at, and all that comes of it. */
          const round = async (after: () => boolean): Promise<void> => {
            await vi.advanceTimersByTimeAsync(AGAIN_MS)
            while (!after()) await loopTurn()
            for (let i = 0; i < 2; i++) expect(rows(await list(here), 'id')).toEqual(onlyWork())
          }
          signInOver(folder, false, 'claude')
          for (let i = 0; i < 2; i++) expect(rows(await list(here), 'id')).toEqual(onlyWork())
          for (const n of [1, 2, 3]) {
            await round(() => tries() > n)
            expect([tries(), endSignIn.mock.calls.length, logged.length]).toEqual([1 + n, calls * (1 + n), lines + n])
          }
          stands = 'running'
          const before = looks
          await round(() => looks > before)
          expect(tries()).toBe(4)
        })

        it.each([
          ['nobody else has', 'bob'],
          ['its engine says nothing of', '?'],
        ])('and is signed in to again, with a login %s: it is kept, and is never taken away', async (_, who) => {
          const here = withLogins('linux'), { id, folder } = await held(here)
          stands = 'running'
          signsIn(folder, who)
          expect(rows(await list(here), 'id')).toEqual(onlyWork())
          expect(await isRefused(folder)).toBe(false)
          stands = 'done'
          signsIn(folder, 'bob')
          expect(rows(await list(here, { refresh: id }), 'id', 'state')).toContainEqual([id, 'in'])
          silentDisk.held = {}
          again(folder)
          expect(rows(await list(here), 'id', 'state')).toContainEqual([id, 'in'])
          expect([readFileSync(join(folder, 'login.json'), 'utf8'), tries()]).toEqual(['bob', 1])
        })

        /** A service one step of which waits, by hand: the [nth] time [step] is asked for once it is armed. */
        function waiting(step: 'rows' | 'shell' | 'end', nth: number) {
          let left = 0, go = (): void => {}, isWaiting = false
          const ends: string[] = [], gate = new Promise<void>((resolve) => { go = resolve })
          const at = async (which: typeof step): Promise<void> => {
            if (which !== step || !left || --left) return
            isWaiting = true
            await gate
          }
          return {
            here: withLogins('linux', {
              rows: async () => { await at('rows'); return [] }, shellAnswers: async () => { await at('shell'); return true },
              door: { ...notSignedOut(async (id) => { ends.push(id); await at('end') }).door! },
            }),
            /** Sign-ins ended since it was armed. */
            ends, go: () => { go() }, arm: () => { left = nth; ends.length = 0 },
            waits: () => vi.waitFor(() => expect(isWaiting).toBe(true), RETRIED),
          }
        }
        const signedInAgain = async (folder: string): Promise<void> => {
          signsIn(folder, 'bob')
          expect(await isRefused(folder)).toBe(false)
          isAdded(folder)
          stands = 'done'
        }

        it.each(['rows', 'shell'] as const)('and is signed in to again as its next try waits for the %s: that sign-in is not ended, and it goes once none runs', async (step) => {
          const { here, ends, go, arm, waits } = waiting(step, 1), { folder } = await held(here), lines = logged.length
          silentDisk.held = {}
          arm()
          again(folder)
          await waits()
          stands = 'running'
          go()
          await vi.waitFor(() => expect(logged.length).toBeGreaterThan(lines), RETRIED)
          expect([existsSync(join(folder, 'login.json')), ends, logged.slice(lines)]).toEqual([true, [], ['[accounts] claude folder not taken away · a sign-in runs']])
          // The person leaves that sign-in: the login that was refused is in there still.
          stands = 'ended'
          expect(rows(await list(here), 'id')).toEqual(onlyWork())
          again(folder)
          await vi.waitFor(() => expect(made()).toEqual(['work']), RETRIED)
        })

        // Its sign-in ends a moment before the try looks at it, signs it out or walks it.
        it.each<[string, 'shell' | 'end', number, number]>([
          ['its next try waits for the shell', 'shell', 1, 0],
          ['its next try ends the sign-ins', 'end', 2, 2],
          ['its next try waits for the shell once more', 'shell', 3, 2],
        ])('and is signed in to with another login as %s: it is kept with all in it', async (_, step, nth, ended) => {
          const { here, ends, go, arm, waits } = waiting(step, nth), { id, folder } = await held(here), lines = logged.length
          silentDisk.held = {}
          arm()
          again(folder)
          await waits()
          await signedInAgain(folder)
          go()
          await vi.waitFor(() => expect(logged.length).toBeGreaterThan(lines), RETRIED)
          expect(logged.slice(lines)).toEqual(['[accounts] claude folder not taken away · somebody signed in'])
          expect([readFileSync(join(folder, 'login.json'), 'utf8'), ends.length]).toEqual(['bob', ended])
          expect(rows(await list(here, { refresh: id }), 'id', 'state')).toContainEqual([id, 'in'])
        })

        it('and is signed in to again, as the other once more: it is refused, is in no list, and goes once it can', async () => {
          const here = withLogins('linux'), { folder } = await held(here)
          expect(await isRefused(folder)).toBe(true)
          await vi.waitFor(() => expect(tries()).toBe(2), RETRIED)
          expect(rows(await list(here), 'id')).toEqual(onlyWork())
          silentDisk.held = {}
          again(folder)
          await vi.waitFor(() => expect(made()).toEqual(['work']), RETRIED)
        })

        it('stays while an agent uses it, in no list, and goes once none does', async () => {
          let all: AgentView[] = []
          const here = withLogins('linux', { rows: async () => all }), { folder } = await held(here)
          silentDisk.held = {}
          all = [agent('a1', { claudeHome: folder })]
          again(folder)
          await vi.waitFor(() => expect(logged).toContain('[accounts] claude folder not taken away · an agent uses it'), RETRIED)
          expect(rows(await list(here), 'id')).toEqual(onlyWork())
          expect(existsSync(join(folder, 'login.json'))).toBe(true)
          all = []
          again(folder)
          await vi.waitFor(() => expect(made()).toEqual(['work']), RETRIED)
        })

        it.each<[string, (isAnswering: () => boolean) => Partial<AccountsDeps>]>([
          ['the shell says nothing', (isAnswering) => ({ shellAnswers: async () => isAnswering() })],
          ['a sign-in can not be ended', (isAnswering) => ({ door: notSignedOut(async () => { if (!isAnswering()) throw new Error('EIO') }).door! })],
        ])('stays in no list also when it can not be signed out once more, as %s', async (_, over) => {
          let isAnswering = true
          const here = withLogins('linux', over(() => isAnswering)), { folder } = await held(here)
          isAnswering = false
          const lines = logged.length
          again(folder)
          await vi.waitFor(() => expect(logged.length).toBeGreaterThan(lines), RETRIED)
          expect(rows(await list(here), 'id')).toEqual(onlyWork())
          isAnswering = true
          silentDisk.held = {}
          again(folder)
          await vi.waitFor(() => expect(made()).toEqual(['work']), RETRIED)
        })

        it.each<[string, (here: Service, id: string, folder: string) => unknown]>([
          // Its sign-out is folders.spec's: here its login is gone, as after it.
          ['a Remove takes it', (here, id, folder) => { rmSync(join(folder, 'login.json')); return here.ask('accounts_remove', { id }) }],
          ['it is deleted by hand', (_, __, folder) => { rmSync(folder, { recursive: true }); again(folder) }],
        ])('and goes as %s: it is in no list, and nothing is known of it', async (_, goes) => {
          const here = withLogins('linux'), { id, folder } = await held(here)
          expect(rows(await list(here), 'id')).toEqual(onlyWork())
          silentDisk.held = {}
          await goes(here, id, folder)
          await vi.waitFor(async () => expect([made(), await isKnown(id)]).toEqual([['work'], false]), RETRIED)
          expect(rows(await list(here), 'id')).toEqual(onlyWork())
          expect(tries()).toBe(1)
        })
      })

      // What was last read of the other may be over: only what it is now has the new one refused (#6033).
      it.each<[string, Identity, Identity, boolean, [string, boolean][]]>([
        ['signed out since', signedIn(X), { state: 'out' }, false, [['1', true], ['work', true]]],
        ["somebody else's since", signedIn(X), signedIn(Y), false, [['1', true], ['work', true]]],
        ['not told now', signedIn(X), { state: 'unknown' }, true, [['1', true], ['work', true]]],
        ["somebody else's as last read", signedIn(Y), signedIn(Y), false, [['1', true]]],
      ])('is told by the other as it is now, %s, each engine asked once at most', async (_, was, is, refused, reads) => {
        const endSignIn = vi.fn(async () => {}), service = started(notSignedOut(endSignIn))
        people.work = was
        await list(service)
        const { id, home: folder } = await adds(service), file = join(folder!, 'session.jsonl')
        writeFileSync(file, 'kept')
        people = { 1: signedIn(X), work: is }
        asked = []
        expect(await isRefused(folder!)).toBe(refused)
        expect(asked).toEqual(reads)
        if (refused) return
        stands = 'done'
        expect(rows(await list(service), 'id', 'state')).toContainEqual([id, 'in'])
        expect([readFileSync(file, 'utf8'), endSignIn.mock.calls]).toEqual(['kept', []])
      })

      // One that can't be told is kept, and nothing found out later takes it away.
      it.each<[string, () => Identity]>([
        ['its engine says nothing', () => ({ state: 'unknown' })],
        ['its check fails', () => { throw new Error('EIO') }],
      ])('is kept when %s as its sign-in ends, and stays with all in its folder once it is told', async (_, its) => {
        const endSignIn = vi.fn(async () => {})
        let isTold = false
        const service = started({ ...notSignedOut(endSignIn), identities: { read: async (account) =>
          nameOf(account) === '1' && !isTold ? its() : people[nameOf(account)] ?? { state: 'out' } } })
        await list(service)
        const { id, home: folder } = await adds(service), file = join(folder!, 'session.jsonl')
        writeFileSync(file, 'kept')
        people['1'] = signedIn(X)
        // As the sign-in ends it (lib/engineSignIn.ts): no answer keeps it.
        expect(await isRefused(folder!).catch(() => false)).toBe(false)
        isAdded(folder!)
        stands = 'done'
        signInOver(folder!, false, 'claude')
        expect(rows(await list(service), 'id', 'state')).toContainEqual([id, 'unknown'])
        isTold = true
        for (let i = 0; i < 2; i++) expect(rows(await list(service, { refresh: id }), 'id', 'state')).toContainEqual([id, 'in'])
        expect([readFileSync(file, 'utf8'), existsSync(join(folder!, ADDING)), endSignIn.mock.calls]).toEqual(['kept', false, []])
      })

      it('waits 20 s for the other to say so, then goes by what was last read of it', async () => {
        let isAsked = false
        const service = started({ identities: { read: (account, fresh) => {
          if (nameOf(account) !== 'work' || !fresh) return Promise.resolve(people[nameOf(account)] ?? { state: 'out' })
          isAsked = true
          return new Promise(() => {})
        } } })
        await list(service)
        const { folder } = await twin(service), answers: boolean[] = []
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
        void isRefused(folder).then((answer) => { answers.push(answer) })
        while (!isAsked && !answers.length) await loopTurn()
        await vi.advanceTimersByTimeAsync(19_999)
        expect(answers).toEqual([])
        await vi.advanceTimersByTimeAsync(1)
        while (!answers.length) await loopTurn()
        expect(answers).toEqual([true])
      })

      it("is refused by the login the other is known by, though it can't be read now: its engine is asked once", async () => {
        const service = started()
        await list(service)
        people.work = { state: 'unknown' }
        await list(service)
        const { folder } = await twin(service)
        asked = []
        expect(await isRefused(folder)).toBe(true)
        expect(asked).toEqual([['1', true], ['work', true]])
      })

      // The Desktop lists after each add, so that each is read as signed out before either is signed in to.
      it('is refused when two are signed in at once: the second one', async () => {
        const service = started(notSignedOut(async () => {})), first = await adds(service)
        await list(service)
        const second = await adds(service, 'c2')
        await list(service)
        people = { 1: signedIn(Y), 2: signedIn(Y) }
        expect(await Promise.all([first, second].map((each) => isRefused(each.home!)))).toEqual([false, true])
      })

      it('that could not be told of holds up no later one', async () => {
        const service = started({ identities: { read: async (account) => {
          if (nameOf(account) === '1') throw new Error('EIO')
          return people[nameOf(account)] ?? { state: 'out' }
        } } })
        const first = await adds(service), second = await adds(service, 'c2')
        people['2'] = signedIn(X)
        rmSync(second.home!, { recursive: true })
        await expect(isRefused(first.home!)).rejects.toThrow('EIO')
        expect(await isRefused(second.home!)).toBe(true)
      })

      it('waits 20 s in all for the others not read yet, then goes by those that answered; a later answer takes nothing away', async () => {
        for (const name of ['silent-1', 'silent-2']) await link(name)
        const late: ((identity: Identity) => void)[] = []
        const service = started({ identities: { read: (account) => nameOf(account).startsWith('silent')
          ? new Promise((resolve) => { late.push(resolve) }) : Promise.resolve(people[nameOf(account)] ?? { state: 'out' }) } })
        const { id, home: folder } = await adds(service), other = await adds(service, 'c2')
        people = { ...people, 1: signedIn(Y), 2: signedIn(X) }
        rmSync(other.home!, { recursive: true })
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
        for (const [each, refused] of [[folder!, false], [other.home!, true]] as const) {
          const before = late.length, answers: boolean[] = []
          void isRefused(each).then((answer) => { answers.push(answer) })
          // Not by `waitFor`, which moves a fake clock on.
          while (late.length < before + 2 && !answers.length) await loopTurn()
          await vi.advanceTimersByTimeAsync(19_999)
          expect(answers).toEqual([])
          await vi.advanceTimersByTimeAsync(1)
          while (!answers.length) await loopTurn()
          expect(answers).toEqual([refused])
        }
        vi.useRealTimers()
        for (const answer of late) answer(signedIn(Y))
        stands = 'done'
        expect(rows(await list(service), 'id')).toContainEqual([id])
      })

      it('is in no list while it is taken away, and in the next one when it could not be: that is not tried again', async () => {
        let ends!: () => void
        const ending = new Promise<never>((_, reject) => { ends = () => { reject(new Error('EIO')) } }), endSignIn = vi.fn(() => ending)
        // The shell is read, as a place that can't be told ends it before that first step.
        const service = started({ ...notSignedOut(endSignIn), shellAnswers: async () => true })
        await list(service)
        const { id, home: folder } = await adds(service)
        people['1'] = signedIn(X)
        expect(await isRefused(folder!)).toBe(true)
        stands = 'ended'
        expect(rows(await list(service), 'id')).toEqual([[idOf('claude default')], [idOf('work')]])
        expect(existsSync(join(folder!, ADDING))).toBe(true)
        await vi.waitFor(() => expect(endSignIn).toHaveBeenCalled())
        ends()
        await vi.waitFor(() => expect(logged).toContain('[accounts] claude folder not taken away · already added, not signed out'))
        for (let i = 0; i < 3; i++) expect(rows(await list(service), 'id', 'state')).toContainEqual([id, 'in'])
        expect(endSignIn).toHaveBeenCalledTimes(1)
      })

      it('says so when it could not be taken away as the accounts can not be written', async () => {
        const service = started()
        await list(service)
        const { folder } = await twin(service)
        expect(await isRefused(folder)).toBe(true)
        // Its first look has this to write, over a folder.
        rmSync(join(places(), 'work'), { recursive: true })
        const file = join(root, 'data', 'accounts.json')
        rmSync(file)
        mkdirSync(join(file, 'in-its-place'), { recursive: true })
        await vi.waitFor(() => expect(logged.filter((line) => line.startsWith('[accounts] a login added already not taken away · '))).toHaveLength(1), RETRIED)
      })

      it('is in no list that is not told how its sign-in stands', async () => {
        const service = started({ door: { ...notSignedOut(async () => {}).door!, signInStands: async () => { throw new Error('EIO') } } })
        const { home: folder } = await adds(service)
        people['1'] = signedIn(X)
        expect(rows(await list(service), 'id')).toEqual([[idOf('claude default')], [idOf('work')]])
        expect(existsSync(join(folder!, ADDING))).toBe(true)
      })
    })

    // Removed, it can be added again; back in the list, as its place has another folder now, it is an account as any (#5896).
    it('a removed account is not one that has its login; one back in the list since its mark went is', async () => {
      const at = join(harnessPath('claude-profiles', home), '1'), before = createAccountStore(join(root, 'data'), { now: Date.now, home, env: async () => ({}) })
      mkdirSync(at, { recursive: true })
      await linkClaudeProfile(at)
      const { id } = await before.add('claude', at)
      await before.setKey(id, X)
      await before.remove(id)
      people = { 1: signedIn(X), 2: signedIn(X), 3: signedIn(X) }
      // The start waits here to finish it, and it is marked meanwhile.
      let isAsked = false, go = (): void => {}
      const gate = new Promise<void>((resolve) => { go = resolve })
      const service = started({ rows: async () => { isAsked = true; await gate; return [] } })
      await vi.waitFor(() => expect(isAsked).toBe(true), { timeout: 10_000 })
      const again = await adds(service)
      expect(await isRefused(again.home!)).toBe(false)
      renameSync(at, join(root, 'was'))
      mkdirSync(at)
      go()
      await vi.waitFor(() => expect(logged).toContain('[accounts] claude old removal dropped · another folder may be at its path'), { timeout: 10_000 })
      const third = await adds(service, 'c2')
      rmSync(third.home!, { recursive: true })
      asked = []
      expect(await isRefused(third.home!)).toBe(true)
      // The one kept is never taken away by the other's return.
      await vi.waitFor(async () => expect(rows(await list(service), 'id', 'state')).toEqual([[idOf('claude default'), 'out'], [again.id, 'in'], [id, 'in']]))
    })

    it('a sign-in in a folder no account being added has is never refused', async () => {
      await link('work')
      people = { work: signedIn(X) }
      const service = started()
      await list(service)
      expect(await isRefused(join(places(), 'work'))).toBe(false)
      expect(await isRefused(join(root, 'nobody'))).toBe(false)
    })

    it('a Codex one cancelled: a status run of its look that Harness ended is counted, by name alone (#5995)', async () => {
      codexEndedByHarness()
      onTestFinished(() => { rmSync(CODEX_LINKED, { force: true }) })
      const service = started()
      const { home: folder } = (await service.ask('accounts_add', { engine: 'codex', creationId: 'c1' })).account
      stands = 'left'
      signInOver(folder!, false, 'claude')
      await vi.waitFor(() => { expect(counted).toContain('account_status_codex_ended_by_harness') })
      expect(counted.filter((metric) => metric.startsWith('account_status_'))).toEqual(['account_status_codex_ended_by_harness'])
    })

    it('and cancelled: its folder goes as the sign-in is over', async () => {
      const service = started(), { home: folder } = await adds(service)
      stands = 'left'
      signInOver(folder!, false, 'claude')
      await vi.waitFor(() => { expect(made()).toEqual([]) })
      expect(rows(await list(service), 'id')).toEqual([[idOf('claude default')]])
    })
  })

  it('that a stopped agent uses goes all the same, and one that is none is not found', async () => {
    await link('work')
    let all = [agent('a1'), agent('a2', { claudeHome: join(places(), 'work'), active: false })]
    const moved: unknown[] = []
    const service = started({ rows: async () => all, door: { ...CORE, usage: async () => null,
      endSignIn: async () => {}, signInStands: async () => 'none', toDefault: async (...asked) => {
        moved.push(asked)
        all = all.map((each) => each.agentId === asked[0] ? { ...each, claudeHome: null } : each)
        return 'done'
      } } })
    expect(await service.ask('accounts_remove', { id: idOf('work') })).toEqual({ ok: true })
    expect(moved).toEqual([['a2', join(places(), 'work')]])
    expect(await service.ask('accounts_remove', { id: 'x' })).toEqual({ error: 'NOT_FOUND' })
  })

  // The core lists a running agent twice: as it is now, then as it was saved to resume from (core/agents/bind.ts).
  it('that a running agent uses is held by it, as it is now, not by its record', async () => {
    await link('work')
    const there = { claudeHome: join(places(), 'work') }, moved: unknown[] = []
    const service = started({ rows: async () => [agent('a1', { ...there, active: true }), agent('a1', { ...there, active: false }), agent('a3', { ...there, active: false })],
      door: { ...CORE, look: async () => ({ state: 'working', dialog: null, commands: 0 }), usage: async () => null,
        endSignIn: async () => {}, signInStands: async () => 'none', toDefault: async (...asked) => { moved.push(asked); return 'done' } } })
    expect(await service.ask('accounts_remove', { id: idOf('work') })).toEqual(staying({ agentId: 'a1', why: 'busy' }))
    expect(moved).toEqual([])
  })

  it('that a running agent has moved off is not held by what was saved of it before', async () => {
    await link('work')
    const service = started({ rows: async () => [agent('a1', { claudeHome: folder('other') }), agent('a1', { claudeHome: join(places(), 'work'), active: false })] })
    expect(await service.ask('accounts_remove', { id: idOf('work') })).toEqual({ ok: true })
  })

  // The core refuses to move a record whose id runs, as a shell (core/agents/lifecycle.ts `createSavedHomeRequest`).
  it('that a conversation uses whose engine has ended is held by it, also while its pane is a shell under the same id', async () => {
    await link('work')
    const service = started({ rows: async () => [agent('a1', { engine: 'terminal' }), agent('a1', { claudeHome: join(places(), 'work'), active: false })],
      door: { ...CORE, usage: async () => null, endSignIn: async () => {}, signInStands: async () => 'none',
        toDefault: async () => 'running' } })
    expect(await service.ask('accounts_remove', { id: idOf('work') })).toEqual({ error: 'IN_USE', agents: ['a1'] })
  })

  it("is in use by what the core lists, in the core's own process", async () => {
    await link('work')
    const core = fakeCore({ dataDir: join(root, 'data'), daemon: { machineId: () => '' }, agents: { all: () => [agent('a3', { claudeHome: join(places(), 'work') })] } })
    // The real update behind Skip: at its start it reads its record in this test's folder, and no Skip comes.
    const requests = startAccounts(core, { home, now: () => now, env: async () => ({}), machines: async () => [], identities: { read: async () => ({ state: 'out' }) },
      door: { ...CORE, usage: async () => null, endSignIn: async () => {}, signInStands: async () => 'none',
        toDefault: async () => 'running' } })
    expect(await requests.accounts_remove!({ id: idOf('work') }, HERE)).toEqual({ error: 'IN_USE', agents: ['a3'] })
  })

  it.each([
    ['accounts_add', { engine: 'claude' }], ['accounts_add', { engine: 'gemini', creationId: 'c' }],
    ['accounts_add', { engine: 'claude', creationId: '' }], ['accounts_remove', {}],
  ])('%s of %j is no request', async (type, payload) => {
    expect(await started().ask(type, payload)).toEqual({ error: 'INVALID_REQUEST' })
  })

  describe('add and remove counts (#5944)', () => {
    const changes = () => counted.filter((metric) => /^account_(add|remove)_/.test(metric))

    it('an add and a remove are counted under their names, and nothing else (#5944)', async () => {
      const service = started()
      const { account } = await service.ask('accounts_add', { engine: 'claude', creationId: 'c1' })
      expect(await service.ask('accounts_add', { engine: 'claude', creationId: 'c1' })).toEqual({ account })
      rmSync(account.home, { recursive: true })
      expect(await service.ask('accounts_remove', { id: account.id })).toEqual({ ok: true })
      expect(counted).toEqual(['account_add_claude_ok', 'account_remove_claude_ok'])
      for (const metric of counted) expect(PRODUCT_USAGE_ACCOUNT_CHANGE_METRICS).toContain(metric)
    })

    it("a refused add, a remove of none, and one not the owner's count nothing", async () => {
      await link('work')
      const service = started(), guest: Asker = { local: false, owner: false, guest: 'kim@example.invalid' }
      expect(await service.ask('accounts_add', { engine: 'claude', path: ofHome('mine') })).toEqual({ error: 'FOLDER_REFUSED' })
      for (const payload of [{ engine: 'claude' }, { engine: 'gemini', creationId: 'c' }, { engine: 'claude', creationId: '' }]) {
        expect(await service.ask('accounts_add', payload)).toEqual({ error: 'INVALID_REQUEST' })
      }
      expect(await service.ask('accounts_remove', { id: 'x' })).toEqual({ error: 'NOT_FOUND' })
      expect(await service.ask('accounts_add', { engine: 'claude', creationId: 'c1' }, guest)).toEqual({ error: 'OWNER_REQUIRED' })
      expect(await service.ask('accounts_remove', { id: idOf('work') }, guest)).toEqual({ error: 'OWNER_REQUIRED' })
      expect(changes()).toEqual([])
    })

    it('a remove whose agents could not be listed: failed, and answered as before', async () => {
      await link('work')
      let fails = false
      const service = started({ rows: async () => { if (fails) throw new Error('no list'); return [] } })
      await list(service)
      fails = true
      expect(await service.ask('accounts_remove', { id: idOf('work') })).toEqual({ error: 'INTERNAL' })
      // None, and System default, which is no account to remove: NOT_FOUND before its agents are listed, and counted as none.
      expect(await service.ask('accounts_remove', { id: 'x' })).toEqual({ error: 'NOT_FOUND' })
      expect(await service.ask('accounts_remove', { id: idOf('claude default') })).toEqual({ error: 'NOT_FOUND' })
      expect(changes()).toEqual(['account_remove_claude_failed'])
    })
  })
})

// An agent whose account is gone goes back to System default (#5895): a stopped one by its record, a running one by the switch a
// person picks by name. Remove is never held by a stopped one.
describe('an account whose login no longer works here (#6030)', () => {
  beforeEach(async () => {
    await link('work'); await link('spare')
    people = { work: signedIn(X), spare: signedIn(Y) }
  })
  /** What the switch keeps of it: marked as it was before the service started. */
  const kept = () => createAccountStore(join(root, 'data'), { now: () => now, home })
  const spare = async (service: Service, payload: Json = {}): Promise<Json> =>
    (await list(service, payload)).accounts.find((row: Json) => row.id === idOf('spare'))

  it('reads signed out, its key kept, though its engine says signed in', async () => {
    await kept().loginExpired('claude', idOf('spare'), 'agent-1', null)
    const service = started()
    expect(await spare(service)).toMatchObject({ key: Y, state: 'out', email: null, organization: null })
    expect((await list(service)).accounts.find((row: Json) => row.id === idOf('work'))).toMatchObject({ key: X, state: 'in' })
  })

  it('reads signed in again once it is signed in to through Harness', async () => {
    await kept().loginExpired('claude', idOf('spare'), 'agent-1', null)
    const service = started()
    expect((await spare(service)).state).toBe('out')
    // A sign-in that did not end well changes nothing.
    signInOver(join(places(), 'spare'), false, 'claude')
    signInOver(join(places(), 'nowhere'), true, 'claude')
    await settled()
    expect([(await spare(service)).state, [...kept().needsSignIn('claude')]]).toEqual(['out', [idOf('spare')]])
    signInOver(join(places(), 'spare'), true, 'claude')
    await vi.waitFor(() => { expect([...kept().needsSignIn('claude')]).toEqual([]) })
    expect(await spare(service)).toMatchObject({ key: Y, state: 'in', email: 'ada@example.invalid' })
  })

  it('System default\'s mark goes on its own sign-in through Harness, and not on another engine\'s', async () => {
    people['claude default'] = signedIn(W)
    await kept().loginExpired('claude', idOf('claude default'), 'agent-1', null)
    started()
    signInOver(null, true, 'codex')
    signInOver(null, false, 'claude')
    await settled()
    expect([...kept().needsSignIn('claude')]).toEqual([idOf('claude default')])
    signInOver(null, true, 'claude')
    await vi.waitFor(() => { expect([...kept().needsSignIn('claude')]).toEqual([]) })
  })

  it('goes on a sign-in into its folder after a read there said signed out', async () => {
    await kept().loginExpired('claude', idOf('spare'), 'agent-1', null)
    people.spare = { state: 'out' }
    const service = started()
    expect((await spare(service, { refresh: idOf('spare') })).state).toBe('out')
    people.spare = signedIn(Y)
    signInOver(join(places(), 'spare'), true, 'claude')
    await vi.waitFor(() => { expect([...kept().needsSignIn('claude')]).toEqual([]) })
  })

  // Signed in to outside Harness, as by `claude auth login`.
  it.each([['the same login', Y], ['another login', W]])('reads signed in, its mark gone, as a read after one that said signed out finds %s', async (_, key) => {
    await kept().loginExpired('claude', idOf('spare'), 'agent-1', null)
    people.spare = { state: 'out' }
    const service = started()
    expect((await spare(service, { refresh: idOf('spare') })).state).toBe('out')
    people.spare = signedIn(key)
    await spare(service, { refresh: idOf('spare') })
    await vi.waitFor(() => { expect([...kept().needsSignIn('claude')]).toEqual([]) })
    expect((await spare(service)).state).toBe('in')
  })

  // As after a /login in its pane: the turn that works of an agent there, one Harness never switched too, is heard, and only
  // while the account is marked.
  it('follows the turns of the agents on it, one never switched too, while it is marked', async () => {
    const session = '00000000-0000-4000-8000-000000000009', path = join(places(), 'spare', 'projects', 'p', `${session}.jsonl`)
    mkdirSync(dirname(path), { recursive: true })
    const line = (type: string, content: unknown) => `${JSON.stringify({ type, isSidechain: false, timestamp: new Date().toISOString(), message: { role: type, content } })}\n`
    writeFileSync(path, line('user', 'go on'))
    const two = { agentId: 'two', engine: 'claude', sessionId: session, claudeHome: join(places(), 'spare'), transcriptPath: path,
      model: null, registeredAt: 1, active: true, frameEpoch: 'core:1' } as AgentView
    await kept().loginExpired('claude', idOf('spare'), 'agent-9', null)
    // With nobody to follow, the line closes.
    let closed = 0
    const service = started({ rows: async () => [two], local: async () => ({ machineId: 'here', request: vi.fn(), close: () => { closed++ }, watch: async (agentIds, heard) => {
      turns = { agentIds, end: (agentId) => { heard(agentId, { type: 'turn_ended', payload: {} }) }, answered: noneFollows }
      return true
    } }) })
    service.tell({ kind: 'running', session: two })
    await vi.waitFor(() => { expect(turns.agentIds).toEqual(['two']) })
    appendFileSync(path, line('assistant', [{ type: 'text', text: 'Done.' }]))
    turns.end('two')
    await vi.waitFor(() => { expect([...kept().needsSignIn('claude')]).toEqual([]) })
    await vi.waitFor(() => { expect(closed).toBe(1) })
  })

  // #6109: the launch of a Codex it started is followed on a line of its own, and its update screen gets Skip at its question.
  it('presses Skip at the update screen a Codex launch asks, on a line of its own that is tried again, and lets the launch go at its end', async () => {
    const UPDATE: Look = { state: 'asks', dialog: 'update', commands: 0 }
    const c1 = { agentId: 'c1', engine: 'codex', sessionId: '', registeredAt: 1, active: true, frameEpoch: 'core:1', launch: { state: 'starting' } } as AgentView
    let look: Look = IDLE
    const pressed: string[] = [], lines: { agentIds: readonly string[]; heard: (agentId: string, type: string) => void }[] = []
    const logged = vi.spyOn(console, 'log').mockImplementation(() => {})
    let updates = 0
    const service = started({
      codexUpdate: { skipped: async () => { updates++ }, resumed: async () => {} },
      door: { ...CORE, look: async () => look, interrupt: async ({ agentId }) => { pressed.push(agentId); look = IDLE; return 'taken' },
        usage: async () => null, endSignIn: async () => {}, signInStands: async () => 'none' },
      local: async () => ({ machineId: 'here', request: vi.fn(), close: () => {}, watch: async (agentIds, heard) => {
        lines.push({ agentIds, heard: (agentId, type) => { heard(agentId, { type, payload: {} }) } })
        // The first line is refused: it says so, and is tried again a second later.
        return lines.length > 1
      } }),
    })
    service.tell({ kind: 'running', session: c1 })
    await vi.waitFor(() => { expect(lines.map(({ agentIds }) => agentIds)).toEqual([['c1'], ['c1']]) }, { timeout: 5_000 })
    expect(logged.mock.calls.flat()).toContain('[accounts] turns not followed · WATCH_REFUSED')
    const line = lines.at(-1)!
    look = UPDATE
    line.heard('c1', 'commander_question')
    await vi.waitFor(() => { expect(pressed).toEqual(['c1']) })
    expect(logged.mock.calls.flat().filter((each) => String(each).startsWith('[codex-update]'))).toEqual([
      // The one the core had running as the service started, counted at its first read: at its prompt then.
      '[codex-update] at the start · 1 Codex · 0 at the screen · 0 unread · 0 working · 1 past', '[codex-update] skip · taken · 0 followed'])
    // Its end, once the read after its key shows it past the screen.
    await vi.waitFor(() => { expect(logged.mock.calls.flat()).toContain('[codex-update] start settled · 1 Codex · 1 skipped · 0 past · 0 left at the screen · 0 still unread · 0 ended') }, { timeout: 10_000 })
    // The program behind it is to be updated (#6109, part 2).
    expect(updates).toBe(1)
    line.heard('c1', 'commander_question_close')
    line.heard('c1', 'turn_ended')
    service.tell({ kind: 'ended', agentId: 'c1' })
    await settled()
    expect(pressed).toEqual(['c1'])
  })

  // A mark can stand for 30 days, and every agent that runs meanwhile asks for a look: they are joined, one under way and one
  // waiting at most, however many ask.
  it('looks at the agents on it one look at a time, with one more at most however many run meanwhile', async () => {
    const at = (agentId: string, folder: string) => ({ agentId, engine: 'claude', sessionId: `00000000-0000-4000-8000-0000000000${agentId.length}0`, claudeHome: join(places(), folder),
      transcriptPath: null, model: null, registeredAt: 1, active: true, frameEpoch: 'core:1' }) as AgentView
    const two = at('two', 'spare'), three = at('three', 'work')
    await kept().loginExpired('claude', idOf('spare'), 'agent-9', null)
    let open!: () => void
    const held = new Promise<void>((resolve) => { open = resolve })
    const service = started({ rows: async () => [two, three] })
    // Its marks read, so that the look the start asks for is behind it.
    await list(service)
    await settled()
    real.beforeLook = (agentId) => agentId === 'two' ? held : Promise.resolve()
    service.tell({ kind: 'running', session: two })
    await vi.waitFor(() => { expect(real.looked).toEqual(['two']) })
    for (let i = 0; i < 10; i++) service.tell({ kind: 'running', session: three })
    await settled()
    open()
    await vi.waitFor(() => { expect(turns.agentIds).toEqual(['two']) })
    await settled()
    expect(real.looked.filter((agentId) => agentId === 'two')).toHaveLength(2)
  })

  // With no mark, or another account's, nobody more than today: no agent of this case was switched, so none.
  it.each([['no account', null], ['another account', 'work']])('follows no agent on an account that isn\'t marked, with %s marked', async (_, other) => {
    const session = '00000000-0000-4000-8000-000000000009', path = join(places(), 'spare', 'projects', 'p', `${session}.jsonl`)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, '')
    const two = { agentId: 'two', engine: 'claude', sessionId: session, claudeHome: join(places(), 'spare'), transcriptPath: path,
      model: null, registeredAt: 1, active: true, frameEpoch: 'core:1' } as AgentView
    if (other) await kept().loginExpired('claude', idOf(other), 'agent-9', null)
    const service = started({ rows: async () => [two] })
    service.tell({ kind: 'running', session: two })
    await list(service)
    await settled()
    expect(turns.agentIds).toEqual([])
  })

  it('keeps the mark as a turn there ends whose conversation can\'t be read', async () => {
    const two = { agentId: 'two', engine: 'claude', sessionId: '00000000-0000-4000-8000-000000000009', claudeHome: join(places(), 'spare'),
      transcriptPath: null, model: null, registeredAt: 1, active: true, frameEpoch: 'core:1' } as AgentView
    await kept().loginExpired('claude', idOf('spare'), 'agent-9', null)
    const service = started({ rows: async () => [two] })
    service.tell({ kind: 'running', session: two })
    await vi.waitFor(() => { expect(turns.agentIds).toEqual(['two']) })
    turns.end('two')
    await settled()
    expect([...kept().needsSignIn('claude')]).toEqual([idOf('spare')])
  })

  it('reads signed in once another login is there, and that one\'s mark goes too', async () => {
    await kept().loginExpired('claude', idOf('spare'), 'agent-1', null)
    const service = started()
    await list(service)
    people.spare = signedIn(W)
    expect(await spare(service, { refresh: idOf('spare') })).toMatchObject({ key: W, state: 'in' })
    await vi.waitFor(() => { expect([...kept().needsSignIn('claude')]).toEqual([]) })
    people.spare = signedIn(Y)
    expect(await spare(service, { refresh: idOf('spare') })).toMatchObject({ key: Y, state: 'in' })
  })

  // Two accounts may share one login, each in its own folder with its own renewal (#5899).
  it('marks that account alone: System default on the same login reads signed in', async () => {
    people['claude default'] = signedIn(Y)
    await kept().loginExpired('claude', idOf('spare'), 'agent-1', null)
    const service = started()
    const rows = (await list(service)).accounts
    expect([idOf('claude default'), idOf('spare')].map((id) => rows.find((row: Json) => row.id === id)?.state)).toEqual(['in', 'out'])
  })

  it('goes with its Remove', async () => {
    await kept().loginExpired('claude', idOf('spare'), 'agent-1', null)
    const service = started()
    await list(service)
    // Its sign-out is folders.spec's: here its folder is gone, which wants none.
    rmSync(join(places(), 'spare'), { recursive: true })
    expect(await service.ask('accounts_remove', { id: idOf('spare') })).toEqual({ ok: true })
    expect([...kept().needsSignIn('claude')]).toEqual([])
  })

  it('a Remove whose mark can\'t be dropped is done all the same, and says so', async () => {
    await kept().loginExpired('claude', idOf('spare'), 'agent-1', null)
    const service = started()
    await list(service)
    rmSync(join(places(), 'spare'), { recursive: true })
    // Where the file is written, a folder that nothing is written over.
    const state = join(root, 'data', 'accounts-state.json')
    rmSync(state)
    mkdirSync(join(state, 'in the way'), { recursive: true })
    expect(await service.ask('accounts_remove', { id: idOf('spare') })).toEqual({ ok: true })
    expect(logged.some((line) => line.startsWith('[accounts] mark not dropped · '))).toBe(true)
  })
})

describe('an account removed, with agents on it', () => {
  const soon = (check: () => unknown) => vi.waitFor(check, { timeout: 10_000 })
  const CLAUDE_ID = '00000000-0000-4000-8000-000000000001', CODEX_ID = '01a20001-1111-7222-8333-444455556666'
  const ROLLOUT = `sessions/2026/12/19/rollout-2026-12-19T10-00-00-${CODEX_ID}.jsonl`
  const codexPlaces = (): string => harnessPath('codex-profiles', home)
  const codexIdOf = (name: string): string => name === 'default' ? idOf('codex default') : profileId('codex', join(codexPlaces(), name))
  /** A Codex account as this release makes one: its conversations are System default's, by its links (codexHistory.ts). */
  const codexAccount = async (name: string): Promise<string> => {
    const path = join(codexPlaces(), name)
    mkdirSync(path, { recursive: true })
    for (const part of CODEX_HISTORY_FOLDERS) {
      mkdirSync(join(home, '.codex', part), { recursive: true })
      symlinkSync(join(home, '.codex', part), join(path, part), 'junction')
    }
    await linkCodexProfile(path)
    return path
  }
  const rollout = (id: string): string => [
    { type: 'session_meta', payload: { id, cwd: '/work/app' } },
    { type: 'event_msg', payload: { type: 'user_message', message: 'go on' } },
  ].map((line) => `${JSON.stringify({ timestamp: new Date(NOW).toISOString(), ...line })}\n`).join('')

  /** The agents as the core lists them, and what the core was asked and did. */
  let all: AgentView[], toDefault: [agentId: string, home: string, path: string | null][], restarts: [agentId: string, home: string | null][]
  let doing: Map<string, Look>
  /** How many background commands each restart was let end. */
  let ending: number[]
  /** What else happens as an agent is switched. */
  let meanwhile: (() => void) | undefined
  let service: Service
  beforeEach(async () => {
    ending = []; meanwhile = undefined
    await link('work')
    mkdirSync(join(home, '.codex'))
    people = { work: signedIn(X), 'claude default': signedIn(Y), cx: signedIn(W), 'codex default': signedIn(Y) }
    all = []; toDefault = []; restarts = []; doing = new Map()
  })

  const begin = (over: Partial<AccountsDeps['door']> = {}): Service => service = started({
    now: Date.now, rows: async () => all,
    door: {
      ...CORE, usage: async () => null, signInStands: async () => 'none',
      // The logout: nobody is signed in there after it. No engine runs here.
      endSignIn: async () => { for (const name of ['work', 'cx']) people[name] = { state: 'out' } },
      look: async ({ agentId }) => doing.get(agentId) ?? IDLE, settled: async ({ agentId }) => doing.get(agentId) ?? IDLE,
      // As the core does: the engine closed, and started again in that home, in the conversation that was copied there.
      restart: async ({ row, home: to, sessionId, commandsMayEnd }) => {
        restarts.push([row.agentId, to]); ending.push(commandsMayEnd)
        const was = all.find(({ agentId }) => agentId === row.agentId)!, moved = { ...was, claudeHome: to, transcriptPath: join(to ?? join(home, '.claude'), 'projects', 'p', basename(was.transcriptPath!)) }
        all = all.map((each) => each.agentId === row.agentId ? moved : each)
        meanwhile?.()
        service.tell({ kind: 'running', session: moved })
        return { ran: 'new', sessionId }
      },
      // The core's own: it says where the conversation is on System default.
      toDefault: async (agentId, from) => {
        const answer = await savedHome({ agentId, home: from })
        toDefault.push([agentId, from, all.find((each) => each.agentId === agentId)!.transcriptPath ?? null])
        if (answer.ok !== true) throw new Error(String(answer.error))
        return 'done'
      },
      ...over,
    },
  })
  /** A Claude Code agent on 'work', in its own conversation there. */
  const onWork = (agentId: string, over: Partial<AgentView> = {}): AgentView => {
    const path = join(folder('work/projects/p'), `${CLAUDE_ID.slice(0, -2)}${all.length.toString().padStart(2, '0')}.jsonl`)
    writeFileSync(path, `${JSON.stringify({ type: 'user', message: { role: 'user', content: 'go on' } })}\n`)
    const row = { agentId, engine: 'claude', sessionId: basename(path, '.jsonl'), claudeHome: join(places(), 'work'), transcriptPath: path,
      model: null, registeredAt: 1, active: false, frameEpoch: 'core:1', ...over } as AgentView
    all.push(row)
    return row
  }
  const savedHome = createSavedHomeRequest({
    live: () => undefined,
    stopped: {
      get: (agentId) => (all.find((each) => each.agentId === agentId) ?? null) as RegisteredSession | null,
      patch: (agentId, patch) => { all = all.map((each) => each.agentId === agentId ? { ...each, ...patch } as AgentView : each); return true },
      resumeReservedAt: () => null,
    },
    standard: async (engine) => join(home, engine === 'codex' ? '.codex' : '.claude'),
  })
  const remove = (name = 'work'): Promise<Json> => service.ask('accounts_remove', { id: name === 'cx' ? codexIdOf('cx') : idOf(name) })
  const listed = async (): Promise<string[]> => (await service.ask('accounts_list')).engines.flatMap((engine: Json) => engine.accounts.map(({ id }: Json) => id))

  // The leader's own case: two stopped agents, a Claude Code one and a Codex one, each on an added account.
  it('stopped ones: each record is on System default, in its own conversation, and the accounts go', async () => {
    const claude = onWork('claude')
    const cx = await codexAccount('cx'), transcriptPath = join(cx, ROLLOUT)
    mkdirSync(dirname(transcriptPath), { recursive: true })
    writeFileSync(transcriptPath, rollout(CODEX_ID))
    all.push({ agentId: 'codex', engine: 'codex', sessionId: CODEX_ID, codexHome: cx, transcriptPath, registeredAt: 1, active: false } as AgentView)
    // By the account's folder, which Remove deletes, its links with it (#5896).
    const real = realpathSync(claude.transcriptPath!)
    begin()
    expect(await remove()).toEqual({ ok: true })
    expect(await remove('cx')).toEqual({ ok: true })
    const copied = join(home, '.codex', ROLLOUT)
    expect(toDefault).toEqual([
      ['claude', join(places(), 'work'), join(home, '.claude', 'projects', 'p', basename(claude.transcriptPath!))],
      ['codex', cx, copied],
    ])
    // Claude Code's is the same file: its history is System default's. Codex's is a copy.
    expect(realpathSync(toDefault[0]![2]!)).toBe(real)
    expect(readFileSync(copied, 'utf8')).toBe(rollout(CODEX_ID))
    expect(all.map(({ claudeHome, codexHome }) => [claudeHome ?? null, codexHome ?? null])).toEqual([[null, null], [null, null]])
    expect(await listed()).toEqual([idOf('claude default'), idOf('codex default')])
    expect(restarts).toEqual([])
    expect(logged).toContain('[accounts] claude stopped agents to System default · 1')
    expect(logged.join('\n')).not.toMatch(/example|accounts-service-|00000000|01a20001/)
  })

  it('a running one, idle: switched to System default as a person picks it, then the account goes', async () => {
    const row = onWork('one', { active: true })
    begin()
    service.tell({ kind: 'running', session: row })
    expect(await remove()).toEqual({ ok: true })
    expect(restarts).toEqual([['one', null]])
    expect(all[0]).toMatchObject({ claudeHome: null })
    expect(await listed()).not.toContain(idOf('work'))
    expect(logged).toContain('[accounts] claude switch · tap · done')
  })

  // #6146: its restart's engine hangs, or has not come up yet, so no switch can take it, and a Remove never waits for one.
  // `inactive`: as the next core has it until its restore.
  it.each([['active', true], ['inactive', false]])('one that waits for its engine, %s: closed, its record on System default, then the account goes', async (_, active) => {
    const row = onWork('one', { active, awaitsEngine: true, processIdentity: null })
    const closed: string[] = []
    begin({
      restart: async () => ({ refused: 'other' }),
      toDefault: async (agentId, from) => all.find((each) => each.agentId === agentId)!.awaitsEngine ? 'running' : ((await savedHome({ agentId, home: from })).ok ? 'done' : 'elsewhere'),
      close: async ({ agentId }) => {
        closed.push(agentId)
        all = all.map((each) => each.agentId === agentId ? { ...each, active: false, awaitsEngine: undefined } : each)
        return true
      },
    })
    if (active) service.tell({ kind: 'running', session: row })
    expect(await remove()).toEqual({ ok: true })
    expect(closed).toEqual(['one'])
    expect(all).toEqual([expect.objectContaining({ agentId: 'one', sessionId: row.sessionId, active: false, claudeHome: null })])
    expect(await listed()).not.toContain(idOf('work'))
  })

  it('one that waits for its engine and can\'t be closed holds the account, named', async () => {
    onWork('one', { active: true, awaitsEngine: true, processIdentity: null })
    begin({ close: async () => false })
    expect(await remove()).toEqual(staying({ agentId: 'one', why: 'unsure' }))
    expect(await listed()).toContain(idOf('work'))
  })

  it('one that waits for its engine holds the account, named, when its close goes wrong, and the log says so', async () => {
    onWork('one', { active: true, awaitsEngine: true, processIdentity: null })
    begin({ close: async () => { throw new Error('PRIVATE') } })
    expect(await remove()).toEqual(staying({ agentId: 'one', why: 'unsure' }))
    expect(await listed()).toContain(idOf('work'))
    expect(logged).toContain('[accounts] agent not closed · Error')
    expect(logged.join('\n')).not.toContain('PRIVATE')
  })

  // The switches before it take up to two minutes, and its engine may be at work by then.
  it('one whose engine came up while another was switched is not closed, and holds the account, named', async () => {
    onWork('one', { active: true, awaitsEngine: true, processIdentity: null })
    const two = onWork('two', { active: true })
    const close = vi.fn(async () => true)
    begin({ close })
    meanwhile = () => { all = all.map((each) => each.agentId === 'one'
      ? { ...each, awaitsEngine: undefined, processIdentity: { pid: 8002, startMarker: 'start-8002', executable: 'claude' } } : each) }
    service.tell({ kind: 'running', session: two })
    expect(await remove()).toEqual(staying({ agentId: 'one', why: 'busy' }))
    expect(restarts).toEqual([['two', null]])
    expect(close).not.toHaveBeenCalled()
    expect(all.map(({ agentId, claudeHome }) => [agentId, claudeHome])).toEqual([['one', join(places(), 'work')], ['two', null]])
    expect(await listed()).toContain(idOf('work'))
  })

  it.each(['closed', 'deleted'] as const)('one that waited, %s by the person while another was switched, is not closed again and holds nothing', async (by) => {
    onWork('one', { active: true, awaitsEngine: true, processIdentity: null })
    const two = onWork('two', { active: true })
    const close = vi.fn(async () => true)
    begin({ close })
    meanwhile = () => { all = all.flatMap((each) => each.agentId !== 'one' ? [each] : by === 'closed' ? [{ ...each, active: false, awaitsEngine: undefined }] : []) }
    service.tell({ kind: 'running', session: two })
    expect(await remove()).toEqual({ ok: true })
    expect(close).not.toHaveBeenCalled()
    expect(all.map(({ agentId, claudeHome }) => [agentId, claudeHome])).toEqual([...by === 'closed' ? [['one', null]] : [], ['two', null]])
  })

  it('one that waits for its engine is not closed while a running one holds the account', async () => {
    onWork('one', { active: true, awaitsEngine: true, processIdentity: null })
    const busy = onWork('two', { active: true })
    doing.set('two', { state: 'working', dialog: null, commands: 0 })
    const close = vi.fn(async () => true)
    begin({ close })
    service.tell({ kind: 'running', session: busy })
    expect(await remove()).toEqual(staying({ agentId: 'two', why: 'busy' }))
    expect(close).not.toHaveBeenCalled()
  })

  // System default with the account's own sign-in is a place to go like any other (#5893): Remove moves its agent there too.
  it('a running one, idle, where System default has the same sign-in: switched there, then the account goes', async () => {
    people['claude default'] = people.work
    const row = onWork('one', { active: true })
    begin()
    service.tell({ kind: 'running', session: row })
    expect(await remove()).toEqual({ ok: true })
    expect(restarts).toEqual([['one', null]])
    expect(await listed()).not.toContain(idOf('work'))
  })

  it.each<[string, Look, Json]>([
    // #6005: an agent at work is `busy`, the daemon's one name for it, as its switch says; one asking the person is `asks` (#6023).
    ['mid-turn', { state: 'working', dialog: null, commands: 0 }, { why: 'busy' }],
    ['at a question', { state: 'asks', dialog: null, commands: 0 }, { why: 'asks' }],
    ['with unsent text', { state: 'draft', dialog: null, commands: 0 }, { why: 'draft' }],
  ])('a running one %s stops it, named, and nothing changes: not the stopped ones either', async (_, look, said) => {
    const row = onWork('one', { active: true })
    onWork('two')
    doing.set('one', look)
    begin()
    service.tell({ kind: 'running', session: row })
    expect(await remove()).toEqual(staying({ agentId: 'one', ...said }))
    expect([restarts, toDefault]).toEqual([[], []])
    expect(await listed()).toContain(idOf('work'))
    expect(people.work).toEqual(signedIn(X))
  })

  // Background commands never hold Remove: the switch ends those read now, as Move all's does (#5820), and the agent is told to
  // start them again by the switch's own message.
  it('a running one, idle, with 2 background commands: switched to System default with them ending, then the account goes', async () => {
    const row = onWork('one', { active: true })
    doing.set('one', { ...IDLE, commands: 2 })
    begin()
    service.tell({ kind: 'running', session: row })
    expect(await remove()).toEqual({ ok: true })
    expect([restarts, ending]).toEqual([[['one', null]], [2]])
    expect(all[0]).toMatchObject({ claudeHome: null })
    expect(await listed()).not.toContain(idOf('work'))
  })

  // Seen by the check, or by the switch as it is about to close the agent.
  it.each([1, 2])('one that starts another background command after %i reads stops it, named with them all, and the account stays', async (before) => {
    const row = onWork('one', { active: true })
    let reads = 0
    begin({ look: async () => ({ ...IDLE, commands: reads++ < before ? 2 : 3 }), settled: async () => ({ ...IDLE, commands: 3 }) })
    service.tell({ kind: 'running', session: row })
    expect(await remove()).toEqual(staying({ agentId: 'one', why: 'commands', commands: 3 }))
    expect(restarts).toEqual([])
    expect(await listed()).toContain(idOf('work'))
  })

  it('every running one that can\'t go now is named, each with its reason, up to 16, and nothing changes', async () => {
    // One more than are named: the 16th ends the look.
    const rows = Array.from({ length: 19 }, (_, i) => onWork(`r${i}`, { active: true }))
    doing.set('r0', { state: 'working', dialog: null, commands: 0 })
    doing.set('r2', { ...IDLE, commands: 1 })
    for (let i = 3; i < 19; i++) doing.set(`r${i}`, { state: 'draft', dialog: null, commands: 0 })
    begin()
    for (const row of rows) service.tell({ kind: 'running', session: row })
    // r2's background command holds it no more.
    expect(await remove()).toEqual(staying({ agentId: 'r0', why: 'busy' },
      ...Array.from({ length: 15 }, (_, i) => ({ agentId: `r${i + 3}`, why: 'draft' }))))
    expect([restarts, toDefault]).toEqual([[], []])
  })

  it('System default signed out: a running one stops it; stopped ones go all the same', async () => {
    people['claude default'] = { state: 'out' }
    const row = onWork('one', { active: true })
    begin()
    service.tell({ kind: 'running', session: row })
    expect(await remove()).toEqual(staying({ agentId: 'one', why: 'signed_out' }))
    expect([restarts, toDefault]).toEqual([[], []])
    all = []
    onWork('two')
    expect(await remove()).toEqual({ ok: true })
    expect(toDefault.map(([agentId]) => agentId)).toEqual(['two'])
  })

  it('System default at its limit: a running one stops it, with when that ends', async () => {
    const resetsAt = Math.round((Date.now() + HOUR) / 1000) * 1000
    const row = onWork('one', { active: true })
    begin({ usage: async () => ({ key: Y, windows: [{ window: 'five_hour', usedPercent: 100, resetsAt, at: Date.now() }] }) })
    service.tell({ kind: 'running', session: row })
    await soon(async () => expect(await remove()).toEqual(staying({ agentId: 'one', why: 'no_room', resetsAt })))
    expect(restarts).toEqual([])
  })

  it('a stopped Codex one started by hand there, whose record names no account: by its conversation', async () => {
    const cx = await codexAccount('cx'), transcriptPath = join(cx, ROLLOUT)
    mkdirSync(dirname(transcriptPath), { recursive: true })
    writeFileSync(transcriptPath, rollout(CODEX_ID))
    all.push({ agentId: 'codex', engine: 'codex', sessionId: CODEX_ID, codexHome: null, transcriptPath, registeredAt: 1, active: false } as AgentView)
    begin()
    expect(await remove('cx')).toEqual({ ok: true })
    expect(toDefault).toEqual([['codex', cx, join(home, '.codex', ROLLOUT)]])
  })

  it("a switch that doesn't end done stops it, names the agent, and the account stays", async () => {
    const row = onWork('one', { active: true })
    begin({ restart: async ({ row: { agentId } }) => { restarts.push([agentId, null]); return { refused: 'other' } } })
    service.tell({ kind: 'running', session: row })
    expect(await remove()).toEqual(staying({ agentId: 'one', why: 'went_back' }))
    expect(await listed()).toContain(idOf('work'))
  })

  it("one this computer's Harness can't switch, or another's agent, stops it: an older core, a guest's", async () => {
    const row = onWork('one', { active: true })
    begin({ moves: async () => false })
    expect(await remove()).toEqual({ error: 'UNSUPPORTED' })
    all = [{ ...row, guest: 'kim@example.invalid' } as AgentView]
    begin()
    expect(await remove()).toEqual(staying({ agentId: 'one', why: 'busy' }))
    expect([restarts, toDefault]).toEqual([[], []])
  })

  it('one whose switch to another account is closing it already stops it', async () => {
    await link('spare')
    people.spare = signedIn(W)
    const row = onWork('one', { active: true })
    let go!: () => void
    const open = new Promise<void>((resolve) => { go = resolve })
    begin({ restart: async ({ row: { agentId }, home: to, sessionId }) => { restarts.push([agentId, to]); await open; return { ran: 'new', sessionId } } })
    service.tell({ kind: 'running', session: row })
    expect(await service.ask('accounts_switch', { agentId: 'one', to: idOf('spare') })).toEqual({ state: 'moving' })
    await soon(() => expect(restarts).toHaveLength(1))
    expect(await remove()).toEqual(staying({ agentId: 'one', why: 'busy' }))
    go()
  })

  it.each<[string, Look | Error, string]>([
    ['began a turn, and waits for its end', { state: 'working', dialog: null, commands: 0 }, 'busy'],
    ['asks, and waits for its answer (#6023)', { state: 'asks', dialog: null, commands: 0 }, 'asks'],
    ["waits, and can't be looked at by then", new Error('planted'), 'busy'],
    ['is still being restarted', IDLE, 'unsure'],
  ])('one whose switch is not over in 2 minutes stops it: it %s', async (_, after, why) => {
    let clock = Date.now(), reads = 0
    const first = onWork('one', { active: true }), second = onWork('second', { active: true })
    service = started({
      now: () => clock, rows: async () => all,
      door: {
        ...CORE, usage: async () => null, signInStands: async () => 'none', endSignIn: async () => {},
        // The second is idle as it is checked, and then as its own switch says.
        look: async ({ agentId }) => {
          if (agentId !== 'second' || !restarts.length) return IDLE
          // It works as its switch comes to it, and is read once more for why it waits.
          if (after instanceof Error && reads++) throw after
          return after instanceof Error ? { ...IDLE, state: 'working' } : after
        },
        settled: async () => IDLE,
        restart: async ({ row, home: to, sessionId }) => {
          restarts.push([row.agentId, to])
          if (row.agentId === 'second') return new Promise(() => {})
          // The first takes the time of both.
          clock += 3 * MINUTE
          const moved = { ...first, claudeHome: to, transcriptPath: join(home, '.claude', 'projects', 'p', basename(first.transcriptPath!)) }
          all = all.map((each) => each.agentId === 'one' ? moved : each)
          service.tell({ kind: 'running', session: moved })
          return { ran: 'new', sessionId }
        },
      },
    })
    for (const row of [first, second]) service.tell({ kind: 'running', session: row })
    expect(await remove()).toEqual(staying({ agentId: 'second', why }))
    expect(await listed()).toContain(idOf('work'))
  })

  it('stopped ones past 2 minutes stay where they are, named, and the account goes', async () => {
    let clock = Date.now()
    onWork('one'); onWork('second')
    service = started({ now: () => clock, rows: async () => all, door: { ...CORE, usage: async () => null,
      signInStands: async () => 'none', endSignIn: async () => { people.work = { state: 'out' } }, toDefault: async (agentId, from) => {
        toDefault.push([agentId, from, null])
        // As the core does: on System default, in its conversation there.
        all = all.map((each) => each.agentId === agentId
          ? { ...each, claudeHome: null, transcriptPath: join(home, '.claude', 'projects', 'p', basename(each.transcriptPath!)) } : each)
        clock += 3 * MINUTE
        return 'done'
      } } })
    expect(await remove()).toEqual({ ok: true, stays: [{ agentId: 'second', why: 'later' }] })
    expect(toDefault.map(([agentId]) => agentId)).toEqual(['one'])
  })

  // Stopped agents never hold an account: one whose conversation can't go is left where it is, and named.
  it("a stopped one whose conversation can't be carried stays where it is, its record and files untouched, and the account goes", async () => {
    const cx = await codexAccount('cx'), transcriptPath = join(cx, ROLLOUT)
    // Its rollout is no file: no switch takes it (copy.ts).
    mkdirSync(transcriptPath, { recursive: true })
    writeFileSync(join(transcriptPath, 'part'), rollout(CODEX_ID))
    all.push({ agentId: 'codex', engine: 'codex', sessionId: CODEX_ID, codexHome: cx, transcriptPath, registeredAt: 1, active: false } as AgentView)
    begin()
    const before = all[0]
    expect(await remove('cx')).toEqual({ ok: true, stays: [{ agentId: 'codex', why: 'unsure' }] })
    // Its file is System default's, by the account's link, which went with the folder.
    expect([toDefault, all, readFileSync(join(home, '.codex', ROLLOUT, 'part'), 'utf8')]).toEqual([[], [before], rollout(CODEX_ID)])
    expect(await listed()).not.toContain(codexIdOf('cx'))
    expect(logged).toContain('[accounts] codex stopped agents to System default · 0 · 1 stays')
  })

  // An engine writes a conversation's file at its first turn: one stopped before that has nothing to copy, and never holds it.
  it('a stopped one whose conversation was never written: on System default, where it would be, and the accounts go', async () => {
    folder('work/projects/p')
    const work = join(places(), 'work'), cx = await codexAccount('cx')
    all.push(
      { agentId: 'claude', engine: 'claude', sessionId: CLAUDE_ID, claudeHome: work, transcriptPath: join(work, 'projects', 'p', `${CLAUDE_ID}.jsonl`), registeredAt: 1, active: false } as AgentView,
      { agentId: 'codex', engine: 'codex', sessionId: CODEX_ID, codexHome: cx, transcriptPath: join(cx, ROLLOUT), registeredAt: 1, active: false } as AgentView,
    )
    begin()
    expect([await remove(), await remove('cx')]).toEqual([{ ok: true }, { ok: true }])
    expect(toDefault).toEqual([
      ['claude', work, join(home, '.claude', 'projects', 'p', `${CLAUDE_ID}.jsonl`)],
      ['codex', cx, join(home, '.codex', ROLLOUT)],
    ])
    // Nothing is made for it there.
    expect(toDefault.map(([, , path]) => existsSync(path!))).toEqual([false, false])
  })

  it('stopped ones past 64 stay where they are, named, and the account goes', async () => {
    for (let i = 0; i < 65; i++) all.push({ agentId: `s${i}`, engine: 'claude', sessionId: null, claudeHome: join(places(), 'work'), transcriptPath: null, registeredAt: 1, active: false } as unknown as AgentView)
    begin()
    expect(await remove()).toEqual({ ok: true, stays: [{ agentId: 's64', why: 'later' }] })
    expect(toDefault).toHaveLength(64)
    expect(logged).toContain('[accounts] claude stopped agents to System default · 64 · 1 stays')
  })

  // A command that arrives twice does its work once: one removal, and both hear how it went.
  it('asked twice at once: each record is moved once', async () => {
    onWork('two')
    begin()
    expect(await Promise.all([remove(), remove()])).toEqual([{ ok: true }, { ok: true }])
    expect(toDefault).toHaveLength(1)
  })

  it('one picked for it meanwhile by name, to the account itself, holds it as before', async () => {
    await link('spare')
    people.spare = signedIn(W)
    let row = onWork('one', { active: true })
    all = [row = { ...row, claudeHome: join(places(), 'spare'), transcriptPath: join(places(), 'spare', 'projects', 'p', basename(row.transcriptPath!)) }]
    let go!: () => void
    const open = new Promise<void>((resolve) => { go = resolve })
    begin({ restart: async ({ row: { agentId }, home: to, sessionId }) => { restarts.push([agentId, to]); await open; return { ran: 'new', sessionId } } })
    service.tell({ kind: 'running', session: row })
    expect(await service.ask('accounts_switch', { agentId: 'one', to: idOf('work') })).toEqual({ state: 'moving' })
    await soon(() => expect(restarts).toHaveLength(1))
    expect(await remove()).toEqual({ error: 'IN_USE', agents: ['one'] })
    go()
  })

  // Codex's own count of how its switch went back, beside the switch's end and its why (#5900).
  it('a Codex agent whose engine starts again on its own account went back, and is counted so once', async () => {
    const cx = await codexAccount('cx'), transcriptPath = join(home, '.codex', ROLLOUT)
    mkdirSync(dirname(transcriptPath), { recursive: true })
    writeFileSync(transcriptPath, rollout(CODEX_ID))
    const row = { agentId: 'codex', engine: 'codex', sessionId: CODEX_ID, codexHome: join(home, '.codex'), claudeHome: null, transcriptPath,
      model: null, registeredAt: 1, active: true, frameEpoch: 'core:1' } as AgentView
    all.push(row)
    begin({ restart: async ({ row: { agentId }, home: to, sessionId }) => { restarts.push([agentId, to]); return { ran: 'old', sessionId } } })
    service.tell({ kind: 'running', session: row })
    expect(await service.ask('accounts_switch', { agentId: 'codex', to: codexIdOf('cx') })).toEqual({ state: 'moving' })
    const ends = () => counted.filter((metric) => metric.startsWith('account_switch_') || metric.startsWith('account_codex_'))
    await soon(() => expect(ends()).toHaveLength(3))
    await settled()
    expect(restarts).toEqual([['codex', cx]])
    expect(ends().toSorted()).toEqual(['account_codex_went_back_launch', 'account_switch_codex_tap_went_back', 'account_switch_refused_went_back'])
    for (const metric of ends()) expect(PRODUCT_USAGE_ACCOUNT_METRICS).toContain(metric)
  })
})

describe("the account's own people alone", () => {
  // The lists' requests keep the models service's rule, the owner's of this computer (accounts/profileLists.ts).
  it.each(ACCOUNTS_REQUESTS.filter((type) => type.startsWith('accounts_')).flatMap((type) => [
    [type, 'a guest', { local: false, owner: false, guest: 'kim@example.invalid' }],
    [type, 'another account this computer is shared with', { local: false, owner: true }],
  ] as [string, string, Asker][]))('%s from %s is refused', async (type, _, asker) => {
    await link('work')
    other.answer = holds([])
    const service = started()
    expect(await service.ask(type, { engine: 'claude', action: 'dismiss', path: folder('x'), id: idOf('work') }, asker)).toEqual({ error: 'OWNER_REQUIRED' })
    expect(await service.ask(type, { newAgents: true }, asker)).toEqual({ error: 'OWNER_REQUIRED' })
    expect(asked).toEqual([])
  })
})

describe('the lists of the folders linked by hand (#5896)', () => {
  // The apps compute these ids from the folders with no machine id; the core's process has one (#5962).
  it.each(['machine-1', ''])('answers the four profile requests as the models service did, one id per folder whatever machine id the core has (%j)', async (machineId) => {
    // The core never answers here: the start's walk, which takes a folder of the person's off the list, is not this case's.
    const service = started({ connected: new Promise(() => {}) }, machineId), work = ofHome('work')
    const profile = { id: profileId('claude', work), path: work, label: 'work' }
    expect(await service.ask('claude_profile_link', { path: work })).toEqual({ profile })
    const { profiles } = await service.ask('claude_profiles_list', { observedPaths: [7] })
    expect(profiles).toContainEqual(profile)
    expect(profiles).toContainEqual(expect.objectContaining({ id: '94f419e212902b56', default: true }))
    expect(await service.ask('codex_profile_link', { path: work })).toEqual({ profile: { path: work, label: 'work' } })
    expect((await service.ask('codex_profiles_list')).profiles).toContainEqual({ path: work, label: 'work', id: profileId('codex', work) })
    expect(await service.ask('claude_profile_link', { path: join(root, 'gone') })).toEqual({ error: 'NOT_FOUND' })
    // The person's alone, as accounts_list is: not another account this computer is shared with, though it is an owner here.
    expect(await service.ask('codex_profiles_list', {}, { local: false, owner: false })).toEqual({ error: 'OWNER_REQUIRED' })
    expect(await service.ask('codex_profiles_list', {}, { local: false, owner: true })).toEqual({ error: 'OWNER_REQUIRED' })
    expect(await service.ask('codex_profiles_list', {}, AWAY)).toHaveProperty('profiles')
  })

  it("an unlink is this computer's person's alone, as accounts_remove is, and never takes an account's path", async () => {
    await link('work')
    const service = started({ connected: new Promise(() => {}) }), work = join(places(), 'work'), hand = ofHome('hand')
    await isUp(service)
    await linkClaudeProfile(hand)
    expect(await service.ask('claude_profile_unlink', { path: work })).toEqual({ error: 'ACCOUNT_FOLDER' })
    expect(await service.ask('claude_profile_unlink', { path: hand }, { local: false, owner: true })).toEqual({ error: 'OWNER_REQUIRED' })
    expect(JSON.parse(readFileSync(LINKED_FILE, 'utf8'))).toEqual([work, hand])
    expect(await service.ask('claude_profile_unlink', { path: hand }, AWAY)).toEqual({ ok: true })
    expect(JSON.parse(readFileSync(LINKED_FILE, 'utf8'))).toEqual([work])
  })
})

describe('at its start, what an earlier release left (#5896)', () => {
  it("old removals run once the core answers, with its rows: a folder of the person's agents go to System default, then its links and its path", async () => {
    const mine = ofHome('mine'), projects = join(mine, 'projects')
    mkdirSync(join(home, '.claude', 'projects'), { recursive: true })
    symlinkSync(join(home, '.claude', 'projects'), projects, 'junction')
    await linkClaudeProfile(mine)
    let all = [{ agentId: 'a1', engine: 'claude', sessionId: null, claudeHome: mine, transcriptPath: null, registeredAt: 1, active: false } as unknown as AgentView]
    // Whether its links were there still as it was moved.
    const moved: [string, boolean][] = []
    let connect = (): void => {}
    const service = started({
      // System default is the home's own .claude, which Harness's link in the folder leads to.
      connected: new Promise((resolve) => { connect = resolve }), rows: async () => all, env: async () => ({ PATH: '', HOME: home }),
      door: { ...CORE, usage: async () => null, endSignIn: async () => {}, signInStands: async () => 'none', toDefault: async (agentId) => {
        moved.push([agentId, existsSync(projects)])
        all = []
        return 'done'
      } },
    })
    await isUp(service)
    const listed = (): string[] => JSON.parse(readFileSync(LINKED_FILE, 'utf8'))
    expect([moved, existsSync(projects), listed(), logged.filter((line) => line.includes("folder of the person's"))]).toEqual([[], true, [mine], []])
    connect()
    await vi.waitFor(() => expect(logged).toContain("[accounts] claude folder of the person's · off the list"), { timeout: 10_000 })
    expect([moved, existsSync(projects), listed()]).toEqual([[['a1', true]], false, []])
  })

  it("a folder linked while the service's first look runs stays listed; one listed before the start leaves", async () => {
    const old = { claude: ofHome('old-claude'), codex: ofHome('old-codex') }, fresh = { claude: ofHome('fresh-claude'), codex: ofHome('fresh-codex') }
    await linkClaudeProfile(old.claude)
    await linkCodexProfile(old.codex)
    // A removal with nothing left but its record: finished last, its line says that the walk is over.
    const gone = join(harnessPath('codex-profiles', home), '1'), before = createAccountStore(join(root, 'data'), { now: () => now, home, env: async () => ({}) })
    mkdirSync(gone, { recursive: true })
    await linkCodexProfile(gone)
    await before.remove((await before.add('codex', gone)).id)
    rmSync(gone, { recursive: true })
    // The look asks what System default is, and waits here.
    let looks = false, go = (): void => {}
    const gate = new Promise<void>((resolve) => { go = resolve })
    const service = started({ env: async () => { looks = true; await gate; return { PATH: '', HOME: home } }, rows: async () => [] })
    await vi.waitFor(() => expect(looks).toBe(true))
    expect(await service.ask('claude_profile_link', { path: fresh.claude })).toHaveProperty('profile')
    expect(await service.ask('codex_profile_link', { path: fresh.codex })).toHaveProperty('profile')
    go()
    await vi.waitFor(() => expect(logged).toContain('[accounts] codex old removals finished · 1 · kept 0'), { timeout: 10_000 })
    expect([LINKED_FILE, CODEX_LINKED].map((file) => JSON.parse(readFileSync(file, 'utf8')))).toEqual([[fresh.claude], [fresh.codex]])
  })

  it('a removed folder Harness made, linked again by hand as the start is about to walk it, is a new account, its files whole', async () => {
    const before = createAccountStore(join(root, 'data'), { now: () => now, home, env: async () => ({}) })
    const at = (engine: 'claude' | 'codex') => join(harnessPath(`${engine}-profiles`, home), '1')
    for (const engine of ['claude', 'codex'] as const) {
      mkdirSync(at(engine), { recursive: true })
      await (engine === 'claude' ? linkClaudeProfile : linkCodexProfile)(at(engine))
      await before.remove((await before.add(engine, at(engine))).id)
    }
    writeFileSync(join(at('claude'), 'notes.md'), 'Mine.')
    // Codex's has nothing left but its record: finished last, its line says that the walk is over.
    rmSync(at('codex'), { recursive: true })
    let asked = false, go = (): void => {}
    const gate = new Promise<void>((resolve) => { go = resolve })
    const service = started({ rows: async () => { asked = true; await gate; return [] } })
    await vi.waitFor(() => expect(asked).toBe(true), { timeout: 10_000 })
    expect(await service.ask('claude_profile_link', { path: at('claude') })).toHaveProperty('profile')
    go()
    await vi.waitFor(() => expect(logged).toContain('[accounts] codex old removals finished · 1 · kept 0'), { timeout: 10_000 })
    expect([readFileSync(join(at('claude'), 'notes.md'), 'utf8'), JSON.parse(readFileSync(LINKED_FILE, 'utf8'))]).toEqual(['Mine.', [at('claude')]])
  })
})

/** A turn Claude Code refused at the 5-hour limit, as it wrote it, [at] that time and with three hours to its reset. */
function refused(at: number): string {
  const lines = readFileSync(new URL('../accounts/__fixtures__/stops/claude-five-hour.jsonl', import.meta.url), 'utf8').split('\n').filter(Boolean)
  return lines.map((line) => {
    const row = JSON.parse(line)
    if (row.timestamp) row.timestamp = new Date(at).toISOString()
    if (row.apiErrorParams) row.apiErrorParams.rate_limit_info.resetsAt = Math.round((at + 3 * HOUR) / 1000)
    return `${JSON.stringify(row)}\n`
  }).join('')
}

const SESSION = '00000000-0000-4000-8000-000000000001', OTHER_SESSION = '00000000-0000-4000-8000-000000000002'

// Codex says on its screen alone how many commands run, once its turn is over (#6127): by the service's own door.
describe('a Codex with two background commands', () => {
  const CODEX = '01a20001-1111-7222-8333-444455556666', ROLLOUT = `sessions/2026/12/24/rollout-2026-12-24T10-00-00-${CODEX}.jsonl`
  const soon = (check: () => unknown) => vi.waitFor(check, { timeout: 10_000 })
  let agent: AgentView, spare: string, activity: string, service: Service
  /** What each restart was asked, how often Esc was pressed, and how many commands its screen counts. */
  let restarts: Json[], pressed: number, count: number
  /** Runs as the core is asked for a look: one that throws is a look it can't give. */
  let looking: () => void
  beforeEach(async () => {
    spare = join(harnessPath('codex-profiles', home), 'spare')
    mkdirSync(spare, { recursive: true })
    for (const part of CODEX_HISTORY_FOLDERS) {
      mkdirSync(join(home, '.codex', part), { recursive: true })
      symlinkSync(join(home, '.codex', part), join(spare, part), 'junction')
    }
    await linkCodexProfile(spare)
    people = { 'codex default': signedIn(X), spare: signedIn(Y) }
    restarts = []; pressed = 0; count = 2; activity = 'idle'; looking = () => {}
    agent = { agentId: 'one', engine: 'codex', sessionId: CODEX, codexHome: null, claudeHome: null, model: null, transcriptPath: join(home, '.codex', ROLLOUT),
      registeredAt: 1, active: true, frameEpoch: 'core:1' } as AgentView
    mkdirSync(dirname(agent.transcriptPath!), { recursive: true })
  })

  /** What the daemon answers, as the core does. */
  const answer = async (type: string, payload: Json): Promise<Json> => {
    switch (type) {
      case 'agent_close': looking(); return activity === 'idle' ? { activity, backgroundCommands: null, background: { count } } : { activity }
      case 'agent_keys': pressed++; activity = 'idle'; return { ok: true }
      case 'agent_restart':
        restarts.push(payload)
        service.tell({ kind: 'ended', agentId: 'one' })
        agent = { ...agent, codexHome: payload.home, transcriptPath: join(payload.home ?? join(home, '.codex'), ROLLOUT) }
        service.tell({ kind: 'running', session: agent })
        return { state: 'created', agent: { sessionId: CODEX } }
      case 'input_ack': return { state: 'taken' }
      case 'usage_read': return { providers: [] }
      default: throw new Error(`not asked here: ${type}`)
    }
  }
  /** It runs on System default, and its last turn ended by itself, or at its five-hour limit. */
  const runs = (limited = false): void => {
    const spent = { primary: { used_percent: 100, window_minutes: 300, resets_at: Math.round((Date.now() + 3 * HOUR) / 1000) } }
    writeFileSync(agent.transcriptPath!, [
      { type: 'session_meta', payload: { id: CODEX, cwd: '/work/app' } },
      { type: 'event_msg', payload: { type: 'task_started', turn_id: 't' } },
      { type: 'event_msg', payload: { type: 'user_message', message: 'go on' } },
      ...limited ? [{ type: 'event_msg', payload: { type: 'token_count', rate_limits: spent } }] : [],
      { type: 'event_msg', payload: { type: 'task_complete', turn_id: 't',
        ...limited ? { error: { message: "You've hit your usage limit.", codex_error_info: 'usage_limit_exceeded' } } : {} } },
    ].map((line) => `${JSON.stringify({ timestamp: new Date().toISOString(), ...line })}\n`).join(''))
    service = started({
      now: Date.now, rows: async () => [agent], background: backgroundOf,
      door: createCoreDoor(async () => ({ machineId: 'here', features: ['restart-home'], request: answer, watch: async () => true, close: () => {} })),
    })
    service.tell({ kind: 'running', session: agent })
  }
  const spareId = (): string => profileId('codex', spare)
  const pick = (payload: Json): Promise<Json> => service.ask('accounts_switch', { agentId: 'one', ...payload })
  const last = () => service.published.at(-1)?.[1].accountState

  it('at its limit: the choice names them', async () => {
    runs(true)
    await soon(() => expect(last()).toMatchObject({ show: 'choice', to: spareId(), commands: 2 }))
  })

  it('at its limit, its choice made before the screen counted them: a tap is held, and goes once two may end', async () => {
    count = 0
    runs(true)
    await soon(() => expect(last()).toMatchObject({ show: 'choice', to: spareId() }))
    const { stop } = last()
    count = 2
    expect(await pick({ stop, action: 'switch', to: spareId() })).toEqual({ ok: true })
    await soon(() => expect(last()).toMatchObject({ show: 'refused', why: 'commands', commands: 2, stop }))
    expect(restarts).toEqual([])
    expect(await pick({ stop, action: 'switch', to: spareId(), mayEnd: 2 })).toEqual({ ok: true })
    await soon(() => expect(restarts).toEqual([expect.objectContaining({ home: spare, endBackground: 2 })]))
  })

  it('at work, picked by name: it is held once its turn ends', async () => {
    activity = 'working'
    runs()
    await pick({ to: spareId() })
    await soon(() => expect([last()?.show, turns.agentIds]).toEqual(['waiting', ['one']]))
    activity = 'idle'
    turns.end('one')
    await soon(() => expect(last()).toMatchObject({ show: 'refused', why: 'commands', commands: 2 }))
    expect(restarts).toEqual([])
  })

  it('picked by name, it is held, and goes once two may end', async () => {
    runs()
    expect(await pick({ to: spareId() })).toEqual({ error: 'REFUSED', why: 'commands', commands: 2 })
    expect(restarts).toEqual([])
    expect(await pick({ to: spareId(), mayEnd: 2 })).toEqual({ state: 'moving' })
    await soon(() => expect(restarts).toEqual([expect.objectContaining({ home: spare, endBackground: 2 })]))
  })

  it('by its label, it is held too; and --now ends those that run', async () => {
    runs()
    await service.ask('accounts_update', { engine: 'codex', action: 'rename', id: spareId(), name: 'Work' })
    const ask = (payload: Json = {}): Promise<Json> => service.ask('accounts_switch', { agentId: 'one', label: 'Work', by: 'tap', ...payload })
    expect(await ask()).toMatchObject({ error: 'COMMANDS', commands: 2 })
    expect(await ask({ now: true })).toMatchObject({ state: 'done', account: 'Work' })
    expect(restarts).toEqual([expect.objectContaining({ home: spare, endBackground: 2 })])
  })

  // Nobody was told of a number, so --now is consent to none: the switch's own look, which works, finds two and holds it.
  it('by its label with --now, where the core can\'t say how many run: it is held, with those the switch then finds (#6127)', async () => {
    runs()
    await service.ask('accounts_update', { engine: 'codex', action: 'rename', id: spareId(), name: 'Work' })
    const looked: string[] = []
    looking = () => {
      looked.push(looked.length ? 'answered' : 'failed')
      if (looked.length === 1) throw new Error('no answer')
    }
    expect(await service.ask('accounts_switch', { agentId: 'one', label: 'Work', by: 'tap', now: true }))
      .toEqual({ error: 'COMMANDS', account: 'Work', from: 'System default', commands: 2 })
    expect([looked, restarts]).toEqual([['failed', 'answered'], []])
  })

  // Its row says a Now stops its commands, with no number, and that is the consent: its screen counts them only after the turn.
  it('at work, a Now stops its turn, and it goes with no other question', async () => {
    activity = 'working'
    runs()
    await pick({ to: spareId() })
    await soon(() => expect(last()).toMatchObject({ show: 'waiting', uncounted: true }))
    expect(await pick({ action: 'now', mayEnd: 0 })).toEqual({ ok: true })
    await soon(() => expect(logged).toContain('[accounts] codex switch · tap · done'))
    expect([pressed, restarts.length, last()]).toEqual([1, 1, undefined])
  })
})

describe('an agent that stops at its limit', () => {
  let path = '', at = 0
  /** A stop is looked for once its file is quiet, and then every account is read. */
  const soon = (check: () => unknown) => vi.waitFor(check, { timeout: 10_000 })
  const resets = () => Math.round((at + 3 * HOUR) / 1000) * 1000
  const row = (over: Partial<AgentView> = {}): AgentView =>
    ({ agentId: 'one', engine: 'claude', sessionId: SESSION, claudeHome: join(places(), 'work'), model: null, transcriptPath: path, registeredAt: 1, active: true, frameEpoch: 'core:1', ...over }) as AgentView
  const room = (usedPercent: number): UsageWindow => ({ window: 'five_hour', usedPercent, resetsAt: resets(), at: Date.now() })
  beforeEach(async () => {
    at = Date.now()
    await link('work'); await link('spare')
    path = join(folder('work/projects/p'), `${SESSION}.jsonl`)
    people = { work: signedIn(X), spare: signedIn(Y) }
    usage = { work: { key: X, windows: [room(100)] }, spare: { key: Y, windows: [room(20)] } }
  })
  const up = (over: Partial<AccountsDeps> = {}): Service => started({ now: Date.now, ...over })
  const stop = (service: Service, over: Partial<AgentView> = {}) => {
    at = Date.now()
    writeFileSync(path, refused(at))
    service.tell({ kind: 'running', session: row(over) })
  }
  const door = (over: Partial<AccountsDeps['door']>): AccountsDeps['door'] =>
    ({ ...CORE, usage: async () => null, endSignIn: async () => {}, signInStands: async () => 'none', ...over })
  const choices = async (service: Service): Promise<Json[]> => (await service.ask('accounts_choices')).choices
  const offered = () => ({ show: 'choice', stop: expect.stringMatching(/^[0-9a-f]{16}$/), from: idOf('work'), to: idOf('spare'), resetsAt: resets() })

  it('its row has the next account, by ids alone, and a list names them', async () => {
    const service = up()
    await service.ask('accounts_update', { engine: 'claude', action: 'rename', id: idOf('spare'), name: 'Spare' })
    stop(service)
    await soon(() => expect(service.published).toEqual([['one', { accountState: offered() }]]))
    expect(await choices(service)).toEqual([{ agentId: 'one', engine: 'claude', state: offered(), from: 'Account 1', to: 'Spare', codex: false }])
    for (const said of [JSON.stringify(service.published), logged.join('\n')]) expect(said).not.toMatch(/example|Spare|accounts-service-/i)
    // The next look at the same agent has nothing new.
    service.tell({ kind: 'running', session: row({ model: 'claude-opus-5-5' }) })
    expect(service.published).toHaveLength(1)
  })

  // Claude Code's own /usage may take 1-10 s an account, read one after another: the offer doesn't wait for it, and the switch
  // reads the account it goes to again anyway (accounts/switcher.ts `afresh`).
  it('is offered by what is known, with no engine asked for its usage meanwhile (#5807)', async () => {
    let stopping = false
    const asked: Array<string | undefined> = []
    const read: AccountsDeps['door']['usage'] = async (_engine, id, how) => {
      if (stopping) asked.push(how)
      if (stopping && how !== 'known') return new Promise<never>(() => {})
      return usage[Object.keys(usage).find((name) => idOf(name) === id) ?? ''] ?? null
    }
    const service = up({ door: door({ usage: read }) })
    await list(service)
    stopping = true
    stop(service)
    await soon(() => expect(service.published).toEqual([['one', { accountState: offered() }]]))
    expect(asked.length).toBeGreaterThan(0)
    expect(new Set(asked)).toEqual(new Set(['known']))
  })

  it('a stop\'s read by what is known, with nothing known, says no usage is unavailable: Claude Code was not asked (#5819)', async () => {
    usage = { work: usage.work! }
    // Only a stop's reads answer: any other would run Claude Code, and holds here.
    const service = up({ door: door({ usage: async (_engine, id, how) => how !== 'known' ? new Promise<never>(() => {}) : id === idOf('work') ? usage.work! : null }) })
    await settled()
    stop(service)
    await soon(() => expect(service.published).toHaveLength(1))
    const shown = claude(await service.ask('accounts_update', { engine: 'claude', action: 'rename', id: idOf('spare'), name: 'Spare' }) as Json)
    expect(Object.fromEntries(shown.accounts.map((row: Json) => [row.id, row.usageUnavailable]))[idOf('spare')]).toBeUndefined()
  })

  describe('the dials are told', () => {
    const TICK = () => new Promise((resolve) => setImmediate(resolve))

    it('once for the limit and once as it is over, and nothing of what changes none', async () => {
      const tellDials = vi.fn(async () => {})
      const service = up({ tellDials })
      await list(service)
      await settled()
      expect(tellDials).not.toHaveBeenCalled()
      stop(service)
      await soon(() => expect(service.published).toHaveLength(1))
      await TICK()
      expect(tellDials).toHaveBeenCalledTimes(1)
      service.tell({ kind: 'running', session: row({ model: 'claude-opus-5-5' }) })
      await settled()
      expect(tellDials).toHaveBeenCalledTimes(1)
      service.tell({ kind: 'running', session: row({ sessionId: '00000000-0000-4000-8000-000000000002', transcriptPath: join(places(), 'work', 'other.jsonl') }) })
      await TICK()
      expect([tellDials.mock.calls.length, await choices(service)]).toEqual([2, []])
    })

    it('of a name the row says that is another now', async () => {
      const tellDials = vi.fn(async () => {})
      const service = up({ tellDials })
      stop(service)
      await soon(() => expect(tellDials).toHaveBeenCalledTimes(1))
      await service.ask('accounts_update', { engine: 'claude', action: 'rename', id: idOf('spare'), name: 'Spare' })
      await soon(() => expect(tellDials).toHaveBeenCalledTimes(2))
      expect(await choices(service)).toMatchObject([{ to: 'Spare' }])
    })

    it('of a name given on another computer', async () => {
      const tellDials = vi.fn(async () => {})
      const service = up({ tellDials })
      stop(service)
      await soon(() => expect(tellDials).toHaveBeenCalledTimes(1))
      const shared = [{ engine: 'claude', key: Y, name: { value: 'Spare', at: Date.now() }, place: { value: 2, at: 0 }, number: { value: 2, at: 1 } }]
      await service.ask('accounts_sync', { at: Date.now(), shared }, AWAY)
      await soon(() => expect(tellDials).toHaveBeenCalledTimes(2))
      expect(await choices(service)).toMatchObject([{ to: 'Spare' }])
    })

    // The whole team is at one account's limit, and each is found in a turn of the loop of its own.
    it.skipIf(process.platform === 'win32')('of every agent of twelve that stop within a second, at the rate the dials\' listener takes', async () => {
      const dataDir = join(root, 'data'), agents = Array.from({ length: 12 }, (_, i) => `a${i}`), reads: string[][] = []
      mkdirSync(dataDir, { recursive: true })
      const listener = await openDevicesListener({ path: devicesListenerPath(dataDir), log: () => {}, handlers: {
        limits: limitsHandler(() => { void choices(service).then((all) => { reads.push(all.map(({ agentId }) => agentId).sort()) }) }),
      } })
      onTestFinished(() => listener!.close())
      // By its own way to them, which every other test here has none of.
      const service = up({ tellDials: undefined })
      for (const agentId of agents) {
        const transcriptPath = join(folder('work/projects/p'), `${agentId}.jsonl`)
        writeFileSync(transcriptPath, refused(Date.now()))
        service.tell({ kind: 'running', session: row({ agentId, transcriptPath }) })
        await new Promise((resolve) => { setTimeout(resolve, 40) })
      }
      await soon(() => expect(reads.at(-1)).toEqual([...agents].sort()))
      await soon(async () => expect((await choices(service)).length).toBe(12))
    })

    it('one at a time, and once more for all that changed while it was on its way', async () => {
      const heard: (() => void)[] = [], names: string[] = []
      const service = up({ tellDials: () => new Promise((resolve) => { heard.push(resolve) }) })
      stop(service)
      await soon(() => expect(heard).toHaveLength(1))
      for (const name of ['First', 'Second', 'Third']) {
        await service.ask('accounts_update', { engine: 'claude', action: 'rename', id: idOf('spare'), name })
        await TICK()
      }
      expect(heard).toHaveLength(1)
      heard[0]!()
      await soon(() => expect(heard).toHaveLength(2))
      names.push((await choices(service))[0].to)
      heard[1]!()
      await settled()
      expect([heard.length, names]).toEqual([2, ['Third']])
    })

    it('again where they did not hear, until they do, the log says why once and with no word of it, and the limit is as it was', async () => {
      const tellDials = vi.fn(async () => {})
      for (const _ of [1, 2]) tellDials.mockRejectedValueOnce(Object.assign(new Error('/fixture/private'), { code: 'EIO' }))
      const service = up({ tellDials })
      stop(service)
      await soon(() => expect(tellDials).toHaveBeenCalledTimes(3))
      await settled()
      expect(tellDials).toHaveBeenCalledTimes(3)
      expect(logged.filter((line) => line.includes('dials not told'))).toHaveLength(1)
      expect(await choices(service)).toHaveLength(1)
      expect(logged.join()).not.toContain('/fixture/private')
    })
  })

  it('is offered nothing once the agent is in another conversation', async () => {
    const service = up()
    stop(service)
    await soon(() => expect(service.published).toHaveLength(1))
    service.tell({ kind: 'running', session: row({ sessionId: '00000000-0000-4000-8000-000000000002', transcriptPath: join(places(), 'work', 'other.jsonl') }) })
    expect([service.published.at(-1), await choices(service)]).toEqual([['one', {}], []])
  })

  it('reads what is left of each account before it chooses', async () => {
    await link('third')
    people.third = signedIn(W)
    usage.spare = { key: Y, windows: [room(100)] }; usage.third = { key: W, windows: [room(10)] }
    const service = up()
    stop(service)
    await soon(() => expect(service.published).toHaveLength(1))
    expect(service.published[0][1].accountState).toMatchObject({ show: 'choice', to: idOf('third') })
  })

  it('tells the other computers of the limit, and chooses by what they tell', async () => {
    await link('third')
    people.third = signedIn(W)
    other.answer = async () => ({ at: Date.now(), cooldowns: [{ engine: 'claude', key: Y, window: 'five_hour', until: at + HOUR, hitAt: at }], shared: [], accounts: [] })
    const service = up()
    usage.spare = null
    stop(service)
    await soon(() => expect(service.published.at(-1)?.[1].accountState).toMatchObject({ show: 'choice', to: idOf('third') }))
    await soon(() => expect(other.sent.flatMap((each) => each.cooldowns ?? [])).toContainEqual(expect.objectContaining({ key: X, window: 'five_hour', until: resets() })))
  })

  it('a limit another computer tells of changes a choice that is open', async () => {
    const service = up()
    stop(service)
    await soon(() => expect(service.published).toHaveLength(1))
    await service.ask('accounts_sync', { at: Date.now(), cooldowns: [{ engine: 'claude', key: Y, window: 'five_hour', until: at + HOUR, hitAt: Date.now() }] }, AWAY)
    await soon(() => expect(service.published.at(-1)).toEqual(['one', { accountState: expect.objectContaining({ show: 'none', to: idOf('spare') }) }]))
    expect(await choices(service)).toEqual([expect.objectContaining({ from: 'Account 1', to: 'Account 2' })])
  })

  it('a sign-in seen by a list changes it too', async () => {
    const service = up()
    await list(service)
    people.spare = { state: 'out' }
    stop(service)
    await soon(() => expect(service.published.at(-1)?.[1].accountState).toMatchObject({ show: 'choice', why: 'signed_out', to: idOf('spare') }))
    people.spare = signedIn(Y)
    await service.ask('accounts_list', { refresh: idOf('spare') })
    await soon(() => expect(service.published.at(-1)?.[1].accountState).toEqual(offered()))
  })

  it('names one that only another computer is signed in to', async () => {
    rmSync(LINKED_FILE); await link('work')
    other.answer = holds([there(Y)], record(Y, 'Elsewhere'))
    const service = up()
    stop(service)
    await soon(() => expect(service.published.at(-1)?.[1].accountState).toEqual({ show: 'choice', why: 'signed_out', stop: expect.any(String), from: idOf('work'), resetsAt: resets() }))
    expect(await choices(service)).toEqual([expect.objectContaining({ from: 'Account 1', to: 'Elsewhere' })])
    expect(JSON.stringify(service.published)).not.toContain(Y)
  })

  it.each<[string, (service: Service) => void]>([
    ['the person writes to it', () => {
      const prompt = JSON.parse(refused(at).split('\n').find((line) => line.includes('"type":"user"'))!)
      appendFileSync(path, `${JSON.stringify({ ...prompt, timestamp: new Date(at + 1_000).toISOString() })}\n`)
    }],
    ['it has ended', (service) => service.tell({ kind: 'ended', agentId: 'one' })],
  ])('the choice goes when %s', async (_, happens) => {
    const service = up()
    stop(service)
    await soon(() => expect(service.published).toHaveLength(1))
    happens(service)
    await soon(async () => expect(await choices(service)).toEqual([]))
  })

  it('is offered no account whose folder is gone, whatever its engine said a minute ago', async () => {
    const service = up()
    await list(service)
    rmSync(join(places(), 'spare'), { recursive: true })
    stop(service)
    await soon(() => expect(service.published).toHaveLength(1))
    expect(service.published[0][1].accountState).toMatchObject({ show: 'none', from: idOf('work') })
  })

  it('a service that starts again takes off its row what the one before it left there and this one doesn\'t say', async () => {
    const { parts, shown } = keeping(row())
    let isGone = false
    stop(started({ now: Date.now }, '', (session, fields) => { if (!isGone) parts!(session, fields) }))
    await soon(() => expect(shown()).toEqual({ accountState: offered() }))
    // The service goes. The person goes on there by themselves meanwhile.
    isGone = true
    appendFileSync(path, `${JSON.stringify({ type: 'user', timestamp: new Date(at + 1_000).toISOString(), message: { role: 'user', content: 'go on' } })}\n`)
    const after = started({ now: Date.now }, '', parts)
    after.tell({ kind: 'running', session: row() })
    await soon(() => expect(shown()).toEqual({}))
    expect(await choices(after)).toEqual([])
  })

  it.each(['work', 'spare'])('is offered the same by a service that starts again, also when %s was picked for new agents since', async (name) => {
    const before = up()
    stop(before)
    await soon(() => expect(before.published).toHaveLength(1))
    await list(before)
    expect(await before.ask('accounts_update', { engine: 'claude', action: 'use', id: idOf(name) })).not.toHaveProperty('error')
    const offer = before.published.at(-1)
    expect(offer).toEqual(['one', { accountState: offered() }])
    const after = up()
    after.tell({ kind: 'running', session: row() })
    await soon(() => expect(after.published.at(-1)).toEqual(offer))
  })

  it('that another engine took the place of has nothing of it on its row, nor has a service that starts again', async () => {
    const { parts, shown } = keeping(row()), other = row({ engine: 'hermes' })
    let isGone = false
    const before = started({ now: Date.now }, '', (session, fields) => { if (!isGone) parts!(session, fields) })
    stop(before)
    await soon(() => expect(shown()).toEqual({ accountState: offered() }))
    isGone = true
    started({ now: Date.now }, '', parts).tell({ kind: 'running', session: other })
    expect(shown()).toEqual({})
    before.tell({ kind: 'running', session: other })
    expect([before.published.at(-1), await choices(before)]).toEqual([['one', {}], []])
  })

  it('closed and opened again at once, it is offered the same again', async () => {
    const service = up()
    stop(service)
    await soon(() => expect(service.published).toEqual([['one', { accountState: offered() }]]))
    service.tell({ kind: 'ended', agentId: 'one' })
    expect(await choices(service)).toEqual([])
    service.tell({ kind: 'running', session: row() })
    await soon(async () => expect(await choices(service)).toHaveLength(1))
    expect(service.published.at(-1)).toEqual(['one', { accountState: offered() }])
  })

  describe('is counted once a stop', () => {
    it('as another account is offered, however often the choice is made again', async () => {
      const service = up()
      stop(service)
      await soon(() => expect(counted).toEqual(['account_offered_claude']))
      await list(service, { refresh: idOf('spare') })
      service.tell({ kind: 'running', session: row() })
      await settled()
      expect(counted).toEqual(['account_offered_claude'])
    })

    it('as every account is at its limit', async () => {
      // Read before that limit: one of the same millisecond would say there is room.
      usage.spare = { key: Y, windows: [{ ...room(20), at: at - MINUTE }] }
      const service = up()
      const full = [{ engine: 'claude', key: Y, window: 'five_hour', until: at + HOUR, hitAt: Date.now() }]
      await service.ask('accounts_sync', { at: Date.now(), cooldowns: full }, AWAY)
      stop(service)
      await soon(() => expect(service.published.at(-1)?.[1].accountState).toMatchObject({ show: 'none' }))
      await soon(() => expect(counted).toEqual(['account_all_limited_claude']))
      await list(service, { refresh: idOf('spare') })
      await settled()
      expect(counted).toEqual(['account_all_limited_claude'])
    })

    it('not as a sign-in is all there is', async () => {
      const service = up()
      await list(service)
      people.spare = { state: 'out' }
      stop(service)
      await soon(() => expect(service.published.at(-1)?.[1].accountState).toMatchObject({ why: 'signed_out' }))
      expect(counted).toEqual([])
    })

    it('not again by a service that starts again', async () => {
      const before = up()
      stop(before)
      await soon(() => expect(counted).toEqual(['account_offered_claude']))
      const after = up()
      after.tell({ kind: 'running', session: row() })
      await soon(() => expect(after.published).toHaveLength(1))
      await settled()
      expect(counted).toEqual(['account_offered_claude'])
    })
  })

  it('a row whose choice is gone is cleared', async () => {
    const service = up()
    stop(service)
    await soon(() => expect(service.published).toHaveLength(1))
    people.work = { state: 'out' }
    await list(service)
    await soon(() => expect(service.published.slice(1)).toEqual([['one', {}]]))
  })

  it('a core that brings no agent back on another account: no choice, and nothing is read for one', async () => {
    const service = up({ door: door({ moves: async () => { core++; return false } }) })
    let core = 0
    stop(service)
    await soon(() => expect(core).toBe(1))
    await settled()
    expect([service.published, await choices(service), asked]).toEqual([[], [], []])
  })

  it('a core that does not say whether it can: the choice is made, and the switch asks again', async () => {
    const service = up()
    const failing = async (): Promise<never> => { throw Object.assign(new Error('x'), { code: 'EMADEUP' }) }
    const silent = up({ door: door({ look: failing, moves: failing }) })
    expect(service.published).toEqual([])
    stop(silent)
    await soon(() => expect(silent.published).toEqual([['one', { accountState: offered() }]]))
    expect(logged.filter((line) => line.includes('EMADEUP'))).toHaveLength(2)
  })

  it('has the background commands a switch would end', async () => {
    const service = up({ door: door({ look: async () => ({ ...IDLE, commands: 2 }) }) })
    stop(service)
    await soon(() => expect(service.published[0]?.[1].accountState).toMatchObject({ commands: 2 }))
  })

  it('a guest\'s agent, another engine\'s, one with no stop and one whose limit has reset are shown nothing', async () => {
    // As when the computer slept.
    const service = up({ now: () => at + 3 * HOUR + MINUTE })
    const tell = (agentId: string, text: string, over: Partial<AgentView> = {}): void => {
      const transcriptPath = join(folder('work/projects/p'), `${agentId}.jsonl`)
      writeFileSync(transcriptPath, text)
      service.tell({ kind: 'running', session: row({ agentId, transcriptPath, ...over }) })
    }
    const later = refused(at + 10 * MINUTE)
    tell('reset', refused(at))
    tell('guest', later, { guest: 'guest@example.invalid' })
    tell('hermes', later, { engine: 'hermes' })
    tell('fine', '')
    // Looked at one after another, so those before it have been.
    tell('last', later)
    service.tell({ kind: 'purged', agentId: 'gone', sessionIds: [] })
    await soon(() => expect(service.published).toHaveLength(1))
    expect(service.published[0][0]).toBe('last')
    expect((await choices(service)).map(({ agentId }) => agentId)).toEqual(['last'])
  })

  describe('and is switched', () => {
    /** The agent as the core has it; what was asked of the core; and what it does in place of the restart. */
    let agent: AgentView, restarts: Parameters<AccountsDeps['door']['restart']>[0][], said: string[]
    let doing: Look, instead: (() => Promise<Awaited<ReturnType<AccountsDeps['door']['restart']>>>)[]
    let service: Service, reconnect: () => void
    beforeEach(() => { agent = row(); restarts = []; said = []; doing = IDLE; instead = [] })

    /** The core ends the old engine and starts the new one, and tells of both. */
    const moves = (to: string | null): void => {
      service.tell({ kind: 'ended', agentId: 'one' })
      agent = { ...agent, claudeHome: to, transcriptPath: join(to ?? join(home, '.claude'), 'projects', 'p', `${SESSION}.jsonl`) }
      service.tell({ kind: 'running', session: agent })
    }
    const begin = (over: Partial<AccountsDeps> = {}): Service => service = up({
      rows: async () => [agent], reconnected: (listener) => { reconnect = listener },
      door: door({
        look: async () => doing, settled: async () => doing, say: async (_id, text) => { said.push(text); return 'taken' },
        restart: async (ask) => {
          restarts.push(ask)
          const other = instead.shift()
          if (other) return other()
          moves(ask.home)
          return { ran: 'new', sessionId: ask.sessionId }
        },
      }), ...over,
    })
    /** With its choice on its row. */
    const offeredOne = async (over: Partial<AccountsDeps> = {}): Promise<string> => {
      begin(over)
      stop(service)
      await soon(() => expect(service.published).toHaveLength(1))
      return service.published[0][1].accountState.stop
    }
    const pick = (payload: Json): Promise<Json> => service.ask('accounts_switch', { agentId: 'one', ...payload })
    /** A tap on the offer of that stop, which named [to]. */
    const tap = (stop: string, over: Json = {}, asker = HERE): Promise<Json> =>
      service.ask('accounts_switch', { agentId: 'one', stop, action: 'switch', to: idOf('spare'), ...over }, asker)
    const said1 = 'Continue where you left off. Use the same models as before, subagents too.'
    const stoppedLine = (list: string): string => `The switch stopped your background commands: ${list}. Start again the ones you still need.`
    const last = () => service.published.at(-1)?.[1].accountState
    /** Its switch went through: the log says so, once, and its row says nothing of it (#5852). */
    const isMoved = () => soon(() => {
      expect(logged.filter((line) => /^\[accounts\] \w+ switch · \w+ · done$/.test(line))).toHaveLength(1)
      expect(last()).toBeUndefined()
    })

    it('by one tap: its conversation goes on in the next account, and it is told to go on once', async () => {
      const id = await offeredOne()
      expect(await tap(id)).toEqual({ ok: true })
      await isMoved()
      expect(restarts.map(({ home: to, sessionId }) => [to, sessionId])).toEqual([[join(places(), 'spare'), SESSION]])
      expect([said, await choices(service)]).toEqual([[said1], []])
      expect(readFileSync(join(places(), 'spare', 'projects', 'p', `${SESSION}.jsonl`), 'utf8')).toBe(readFileSync(path, 'utf8'))
      expect(service.published.map(([, fields]) => fields.accountState?.show)).toContain('moving')
      expect(JSON.stringify(service.published)).not.toMatch(/example|accounts-service-/)
      // The same tap from another app.
      expect(await tap(id)).toEqual({ error: 'STALE_STOP' })
      // Its first turn there has ended, and another.
      await soon(() => expect(turns.agentIds).toEqual(['one']))
      const sent = service.published.length
      turns.end('one')
      await settled()
      turns.end('one')
      await settled()
      expect([restarts.length, said.length, service.published.length]).toEqual([1, 1, sent])
    })

    // A line that stayed until the agent's next turn ended asked nothing of the person, and never seemed to go (#5852).
    describe('its row says only what asks something of the person', () => {
      const shows = () => service.published.map(([, fields]) => fields.accountState?.show)

      it('none once it has moved, while the tool that asked for it is told it is done', async () => {
        writeFileSync(path, '')
        begin().tell({ kind: 'running', session: agent })
        expect(await service.ask('accounts_switch', { agentId: 'one', label: 'Account 2', by: 'agent' }))
          .toEqual({ state: 'done', account: 'Account 2', from: 'Account 1' })
        // Its moves on the way, then nothing.
        expect([shows().filter((show) => show !== 'moving'), restarts.map(({ home: to }) => to)]).toEqual([[undefined], [join(places(), 'spare')]])
      })

      it('waiting, while its agent is at work', async () => {
        writeFileSync(path, '')
        doing = { ...IDLE, state: 'working' }
        begin({ background: async () => ({ count: 0, lines: [], left: async () => [] }) }).tell({ kind: 'running', session: agent })
        await pick({ to: idOf('spare') })
        await soon(() => expect(last()).toEqual({ show: 'waiting', from: idOf('work'), to: idOf('spare') }))
        expect(await pick({ action: 'cancel' })).toEqual({ ok: true })
      })

      it('moving, while it is under way', async () => {
        let go!: () => void
        const open = new Promise<void>((resolve) => { go = resolve })
        const id = await offeredOne()
        instead = [async () => { await open; moves(join(places(), 'spare')); return { ran: 'new', sessionId: SESSION } }]
        await tap(id)
        await soon(() => expect(restarts).toHaveLength(1))
        expect(last()).toMatchObject({ show: 'moving', stop: id })
        go()
        await soon(() => expect(logged).toContain('[accounts] claude switch · tap · done'))
      })

      it('unsure, when its agent may not have gone on', async () => {
        const id = await offeredOne({ door: door({
          restart: async (ask) => { moves(ask.home); return { ran: 'new', sessionId: ask.sessionId } }, say: async () => 'rejected',
        }) })
        await tap(id)
        await soon(() => expect(last()).toEqual({ show: 'moved', why: 'unsure', stop: id, from: idOf('work'), to: idOf('spare') }))
      })

      it('refused, when it did not start there', async () => {
        const id = await offeredOne()
        instead = [async () => { moves(join(places(), 'work')); return { ran: 'old', sessionId: SESSION } }]
        await tap(id)
        await soon(() => expect(last()).toMatchObject({ show: 'refused', why: 'went_back', stop: id }))
      })
    })

    const says = (...accounts: Heard['accounts']) => async () => ({ at: Date.now(), cooldowns: [], shared: [], accounts })
    it.each<[string, () => void, string]>([
      ['the one after its own has room', () => {}, 'spare'],
      ['the one after its own is spent', () => { other.answer = says(there(W, room(50)), there(Y, room(100))) }, 'claude default'],
      ['the one after its own is signed out', () => { people.spare = { state: 'out' } }, 'claude default'],
      ['the one after its own has not been read, and the next one has room', () => { other.answer = says(there(W, room(20))) }, 'spare'],
      ['none has been read', () => { other.answer = null }, 'spare'],
    ])('and the next account by label is the one it goes to: %s', async (_, change, to) => {
      folder('.claude')
      people['claude default'] = signedIn(W)
      other.answer = says(there(W, room(50)), there(Y, room(20)))
      change()
      const id = await offeredOne()
      const label = to === 'spare' ? 'Account 2' : 'System default'
      expect(await service.ask('accounts_list', { labels: true, next: 'claude', agentId: 'one' })).toMatchObject({ after: 'Account 1', next: { label } })
      expect(restarts).toEqual([])
      await tap(id, { to: idOf(to) })
      await isMoved()
      expect(claude(await service.ask('accounts_list', { labels: true })).accounts.filter((each: Json) => each.agents.length)).toMatchObject([{ label, agents: ['one'] }])
    })

    it('not for another stop, nor for one whose choice is a sign-in or none', async () => {
      expect(await (begin(), tap('x'))).toEqual({ error: 'STALE_STOP' })
      await list(service)
      people.spare = { state: 'out' }
      const id = await offeredOne()
      expect(await tap(id)).toEqual({ error: 'STALE_OFFER' })
      expect(await pick({ stop: id, action: 'back' })).toEqual({ error: 'STALE_STOP' })
      for (const action of ['switch', 'wait', 'dismiss', 'back']) expect(await tap('x', { action })).toEqual({ error: 'STALE_STOP' })
      expect(restarts).toEqual([])
    })

    it('nor for one that has no other account: its row says the limit alone, until it is dismissed', async () => {
      people.spare = { state: 'out' }
      const id = await offeredOne(), { to: _, ...alone } = offered()
      expect(last()).toEqual(alone)
      expect(await choices(service)).toEqual([{ agentId: 'one', engine: 'claude', state: alone, from: 'Account 1', to: null, codex: false }])
      expect(await tap(id)).toEqual({ error: 'STALE_OFFER' })
      expect(await pick({ stop: id, action: 'dismiss' })).toEqual({ ok: true })
      expect([service.published.at(-1), restarts]).toEqual([['one', {}], []])
    })

    describe('goes to the account its button named, or nowhere', () => {
      const THIRD = () => ({ ...offered(), to: idOf('third') })
      const order = (...names: string[]): Promise<Json> => service.ask('accounts_update', { engine: 'claude', action: 'order', ids: names.map((name) => idOf(name)) })
      const shows = () => service.published.map(([, fields]) => fields.accountState?.show)
      /** Nothing is copied or restarted and nothing said. */
      const stays = (): void => {
        expect([restarts, said]).toEqual([[], []])
        expect(shows()).not.toContain('refused')
      }
      beforeEach(async () => {
        await link('third')
        people.third = signedIn(W); usage.third = { key: W, windows: [room(10)] }
      })
      const reads = (): Partial<AccountsDeps> => ({ door: door({
        look: async () => doing, settled: async () => doing, say: async (_id, text) => { said.push(text); return 'taken' },
        restart: async (ask) => { restarts.push(ask); moves(ask.home); return { ran: 'new', sessionId: ask.sessionId } },
        usage: async (_engine, id) => usage[Object.keys(usage).find((name) => idOf(name) === id) ?? ''] ?? null,
      }) })

      it('the offered one was paused before the tap: its line offers the next one, and a tap on the old is STALE_OFFER (#5904)', async () => {
        const id = await offeredOne(reads())
        expect(last()).toEqual(offered())
        await service.ask('accounts_update', { engine: 'claude', action: 'pause', id: idOf('spare'), paused: true })
        expect(await tap(id)).toEqual({ error: 'STALE_OFFER' })
        await settled()
        stays()
        expect(last()).toEqual(THIRD())
      })

      it('the offered one was paused on another computer, which put only that: its line offers the next one (#5999)', async () => {
        await offeredOne(reads())
        expect(last()).toEqual(offered())
        await service.ask('accounts_sync', { at: Date.now(), shared: [record(Y, null, { paused: { value: true, at: Date.now() } })] }, AWAY)
        await soon(() => expect(last()).toEqual(THIRD()))
        stays()
      })

      it.each([['here', HERE], ['another computer of the person\'s', AWAY]])('the order was changed before the tap, from %s: its line offers the new one, which a tap takes', async (_, asker) => {
        const id = await offeredOne(reads())
        expect(last()).toEqual(offered())
        await order('third', 'spare', 'work')
        // At once, while the choice is being made again: a tap is judged by the one the order makes, not by the one before.
        expect(await tap(id, {}, asker)).toEqual({ error: 'STALE_OFFER' })
        await settled()
        stays()
        expect([last(), shows().includes('moving')]).toEqual([THIRD(), false])
        expect(await tap(id, { to: idOf('third') }, asker)).toEqual({ ok: true })
        await isMoved()
        expect(restarts.at(-1)!.home).toBe(join(places(), 'third'))
      })

      it.each<[string, () => unknown]>([
        ['the order is changed as it is tapped', () => order('third', 'spare', 'work')],
        ['it is spent by its fresh reading', () => { usage.spare = { key: Y, windows: [room(100)] } }],
        ['it was signed out', () => { people.spare = { state: 'out' } }],
      ])('%s: its line then offers the new one, and a tap takes that', async (_, happens) => {
        const id = await offeredOne(reads())
        const done = happens()
        expect(await tap(id, {}, AWAY)).toEqual({ ok: true })
        await done
        await soon(() => expect(logged).toContain('[accounts] claude switch · tap · refused'))
        // Not the old offer once more, for as long as the new one takes to be made.
        await soon(() => expect(service.published.slice(shows().lastIndexOf('moving') + 1)).toEqual([['one', { accountState: THIRD() }]]))
        stays()
        expect(await tap(id, { to: idOf('third') })).toEqual({ ok: true })
        await isMoved()
        expect(restarts.at(-1)!.home).toBe(join(places(), 'third'))
      })

      it.each<[string, () => unknown, () => Json]>([
        ['each other is at its limit', () => { usage.spare = { key: Y, windows: [room(100)] } }, () => ({ show: 'none' })],
        ['the only other one was signed out', () => { people.spare = { state: 'out' } }, () => ({ show: 'choice', why: 'signed_out', to: idOf('spare') })],
      ])('%s: its line says that, with the limit', async (_, happens, says) => {
        people.third = { state: 'out' }; usage.third = null
        rmSync(join(places(), 'third'), { recursive: true })
        const id = await offeredOne(reads())
        happens()
        expect(await tap(id)).toEqual({ ok: true })
        await soon(() => expect(last()).toMatchObject({ stop: id, from: idOf('work'), resetsAt: resets(), ...says() }))
        stays()
      })

      it('a refusal with the old one\'s name goes with the tap under it', async () => {
        const id = await offeredOne(reads())
        doing = { ...IDLE, state: 'draft' }
        await tap(id)
        await soon(() => expect(last()).toMatchObject({ show: 'refused', why: 'draft', to: idOf('spare') }))
        await order('third', 'spare', 'work')
        // Each is refused the same way until the choice is made again.
        await soon(async () => expect(await tap(id)).toEqual({ error: 'STALE_OFFER' }))
        expect([last(), restarts]).toEqual([THIRD(), []])
      })

      it('it only doesn\'t answer just now: its line offers it still, and says that it was not switched', async () => {
        const id = await offeredOne({ ...reads(), identities: { read: async (account, fresh = false) =>
          fresh && nameOf(account) === 'spare' ? { state: 'unknown' } : people[nameOf(account)] ?? { state: 'out' } } })
        expect(await tap(id)).toEqual({ ok: true })
        await soon(() => expect(last()).toMatchObject({ show: 'refused', why: 'not_ready', to: idOf('spare') }))
        expect(restarts).toEqual([])
      })

      it('one that names none is no request', async () => {
        const id = await offeredOne(reads())
        for (const to of [undefined, null, '', 5]) expect(await tap(id, { to })).toEqual({ error: 'INVALID_REQUEST' })
        await settled()
        stays()
        expect(last()).toEqual(offered())
      })
    })

    it('and is in another conversation by then: the switch is over, and its choice too', async () => {
      const id = await offeredOne()
      let rests!: () => void
      doing = new Promise<Look>((resolve) => { rests = () => { resolve(IDLE) } }) as unknown as Look
      await tap(id)
      await soon(() => expect(last()).toMatchObject({ show: 'moving' }))
      agent = row({ sessionId: '00000000-0000-4000-8000-000000000002', transcriptPath: join(places(), 'work', 'other.jsonl') })
      service.tell({ kind: 'running', session: agent })
      rests()
      await soon(() => expect(service.published.at(-1)).toEqual(['one', {}]))
      expect([restarts, await choices(service)]).toEqual([[], []])
    })

    it('and what that came to is off the row once the agent is in another conversation', async () => {
      const id = await offeredOne()
      doing = { ...IDLE, commands: 2 }
      await tap(id)
      await soon(() => expect(last()).toMatchObject({ show: 'refused', why: 'commands' }))
      service.tell({ kind: 'running', session: row({ sessionId: '00000000-0000-4000-8000-000000000002', transcriptPath: join(places(), 'work', 'other.jsonl') }) })
      expect([service.published.at(-1), await choices(service)]).toEqual([['one', {}], []])
    })

    it('and comes back in another conversation: it goes back, with its choice still there', async () => {
      const id = await offeredOne(), before = agent
      instead = [async () => {
        agent = { ...agent, claudeHome: join(places(), 'spare'), sessionId: '00000000-0000-4000-8000-000000000002' }
        service.tell({ kind: 'running', session: agent })
        return { ran: 'new', sessionId: null }
      }, async () => {
        agent = before
        service.tell({ kind: 'running', session: agent })
        return { ran: 'new', sessionId: SESSION }
      }]
      await tap(id)
      await soon(() => expect(last()).toMatchObject({ show: 'refused', why: 'went_back' }))
      expect(await choices(service)).toMatchObject([{ agentId: 'one', state: { stop: id, why: 'went_back' } }])
    })

    it.each(['before', 'after'])('and stays in another conversation, which its row says just %s the end: the row says that it did not switch', async (when) => {
      const id = await offeredOne(), other = '00000000-0000-4000-8000-000000000002'
      const there = (): void => service.tell({ kind: 'running', session: agent })
      instead = [async () => {
        agent = { ...agent, claudeHome: join(places(), 'spare'), sessionId: other, transcriptPath: join(places(), 'spare', 'projects', 'p', `${other}.jsonl`) }
        if (when === 'before') there()
        return { ran: 'new', sessionId: other }
      }, async () => ({ refused: 'other' })]
      await tap(id)
      const isSaid = () => expect(last()).toMatchObject({ show: 'refused', why: 'unsure', stop: id })
      await soon(isSaid)
      if (when === 'after') there()
      await settled()
      isSaid()
      // Its choice was for the other conversation, and the line goes with the next turn.
      turns.end('one')
      await soon(() => expect(service.published.at(-1)).toEqual(['one', {}]))
      expect(await choices(service)).toEqual([])
    })

    it('a second tap while the first is under way', async () => {
      let go!: () => void
      const open = new Promise<void>((resolve) => { go = resolve })
      const id = await offeredOne()
      instead = [async () => { await open; moves(join(places(), 'spare')); return { ran: 'new', sessionId: SESSION } }]
      await tap(id)
      await soon(() => expect(restarts).toHaveLength(1))
      expect(await tap(id)).toEqual({ error: 'ALREADY' })
      // Not offered while it is under way.
      expect(await choices(service)).toEqual([])
      go()
      await isMoved()
    })

    it.each(['wait', 'dismiss'])('%s takes the choice off the row, once', async (action) => {
      const id = await offeredOne()
      expect(await pick({ stop: id, action })).toEqual({ ok: true })
      expect([service.published.at(-1), await choices(service)]).toEqual([['one', {}], []])
      expect(await pick({ stop: id, action })).toEqual({ error: 'STALE_STOP' })
    })

    describe("and a wait also waits at Claude Code's own menu", () => {
      const ROWS = ['Stop and wait for limit to reset', 'Wait here, then continue automatically at 4:55am', 'Upgrade your plan']
      const menu = vi.fn<AccountsDeps['door']['waitAtLimitMenu']>()
      beforeEach(() => { menu.mockReset().mockResolvedValue(true) })
      /** With its line on its row, every account read before. */
      const beginAt = async (): Promise<string> => {
        begin({ door: door({ look: async () => doing, settled: async () => doing, usage: async (_engine, id) => usage[id === idOf('spare') ? 'spare' : 'work'], waitAtLimitMenu: menu }) })
        await list(service)
        stop(service)
        await soon(() => expect(service.published).toHaveLength(1))
        return last().stop
      }

      it.each<[string, () => void | Promise<void>, Json]>([
        ['a choice', () => {}, { show: 'choice', to: expect.any(String) }],
        ['a sign-in', async () => { rmSync(LINKED_FILE); await link('work'); other.answer = holds([there(Y)], record(Y, 'Elsewhere')) }, { why: 'signed_out' }],
        ['every account at its limit', () => { usage.spare = { key: Y, windows: [room(100)] } }, { show: 'none' }],
        ['no other account', async () => { rmSync(LINKED_FILE); await link('work') }, { show: 'choice' }],
      ])('at %s: by the rows that the window saw, once, and the app is answered before the pane is', async (_, given, shows) => {
        await given()
        menu.mockReturnValue(new Promise(() => {}))
        const id = await beginAt()
        expect(last()).toMatchObject(shows)
        const wait = () => pick({ stop: id, action: 'wait', menu: ROWS })
        expect(await Promise.all([wait(), wait()])).toEqual([{ ok: true }, { error: 'STALE_STOP' }])
        expect(await wait()).toEqual({ error: 'STALE_STOP' })
        await settled()
        expect([menu.mock.calls, service.published.at(-1), await choices(service)]).toEqual([[[agent, ROWS]], ['one', {}], []])
      })

      it.each([['here', HERE], ['another computer of the person\'s', AWAY]])("from %s, where its own question with those very rows is open by then, which takes any text: nothing is answered, and the line goes", async (_, asker) => {
        const sent: string[] = []
        const asks = { requestId: 'q', questions: [{ key: 'k', q: 'What do you want to do?', options: ROWS, multi: false, canText: true }] }
        const { waitAtLimitMenu } = createCoreDoor(async (told) => {
          told?.('one', asks)
          return { machineId: 'here', close: () => {}, request: async (type: string) => { sent.push(type); return type === 'agent_close' ? { activity: 'needs_input' } : { ok: true } } }
        })
        menu.mockImplementation(waitAtLimitMenu)
        const id = await beginAt()
        expect(await service.ask('accounts_switch', { agentId: 'one', stop: id, action: 'wait', menu: ROWS }, asker)).toEqual({ ok: true })
        expect(service.published.at(-1)).toEqual(['one', {}])
        await soon(() => expect(menu.mock.settledResults).toEqual([{ type: 'fulfilled', value: false }]))
        expect(sent).toEqual(['agent_close'])
        expect(logged.filter((line) => line.includes('menu'))).toEqual(['[accounts] limit menu not answered · not open'])
      })

      it('at a switch that was refused', async () => {
        const id = await beginAt()
        doing = { ...IDLE, state: 'draft' }
        await tap(id)
        await soon(() => expect(last()).toMatchObject({ why: 'draft' }))
        expect(menu).not.toHaveBeenCalled()
        expect(await pick({ stop: id, action: 'wait', menu: ROWS })).toEqual({ ok: true })
        expect(menu.mock.calls).toEqual([[agent, ROWS]])
      })

      it('and what fails there brings nothing back, but one line by its kind', async () => {
        menu.mockRejectedValue(Object.assign(new Error('What do you want to do?'), { code: 'EMADEUP' }))
        const id = await beginAt()
        expect(await pick({ stop: id, action: 'wait', menu: ROWS })).toEqual({ ok: true })
        await settled()
        expect(logged.filter((line) => line.includes('menu'))).toEqual(['[accounts] limit menu not answered · EMADEUP'])
        expect([service.published.at(-1), await choices(service)]).toEqual([['one', {}], []])
      })

      it('not where it is dismissed, for an agent of another computer, at another stop, or with no menu that the window saw', async () => {
        const id = await beginAt()
        expect(await pick({ agentId: 'elsewhere', stop: id, action: 'wait', menu: ROWS })).toEqual({ error: 'STALE_STOP' })
        expect(await pick({ stop: 'x', action: 'wait', menu: ROWS })).toEqual({ error: 'STALE_STOP' })
        for (const what of ['2', [2], ['a', 3]]) expect(await pick({ stop: id, action: 'wait', menu: what })).toEqual({ error: 'INVALID_REQUEST' })
        expect(await pick({ stop: id, action: 'dismiss', menu: ROWS })).toEqual({ ok: true })
        await settled()
        expect(menu).not.toHaveBeenCalled()
      })
    })

    it('one that is refused says why, with the choice still there; then it goes through', async () => {
      const id = await offeredOne()
      doing = { ...IDLE, commands: 2 }
      await tap(id)
      const refusal = { show: 'refused', why: 'commands', commands: 2, stop: id, from: idOf('work'), to: idOf('spare'), resetsAt: resets() }
      await soon(() => expect(last()).toEqual(refusal))
      expect(await choices(service)).toEqual([expect.objectContaining({ state: refusal, from: 'Account 1', to: 'Account 2' })])
      await tap(id, { mayEnd: 2 })
      await isMoved()
      expect(restarts.map(({ commandsMayEnd }) => commandsMayEnd)).toEqual([2])
    })

    it('a conversation that another engine has open is not switched', async () => {
      const id = await offeredOne()
      real.elsewhere = async () => true
      await tap(id)
      await soon(() => expect(last()).toMatchObject({ show: 'refused', why: 'two_panes', stop: id }))
      expect(restarts).toEqual([])
    })

    // A Codex home on a volume that doesn't answer can't say whether another app writes the conversation (writerLocks.ts):
    // gone ahead, the switch could resume it beside its writer (#5982's review). Not ready, as the check before a switch says:
    // nothing moved, so it never went back, and another try may go.
    it('a home that does not answer the look: it is not switched, and refused as not ready', async () => {
      const id = await offeredOne()
      real.elsewhere = async () => { throw Object.assign(new Error('ETIMEDOUT'), { code: 'ETIMEDOUT' }) }
      await tap(id)
      await soon(() => expect(last()).toMatchObject({ show: 'refused', why: 'not_ready', stop: id }))
      expect(restarts).toEqual([])
      expect(counted.filter((metric) => metric.includes('went_back'))).toEqual([])
    })

    it.each<[string, () => Promise<null>, string]>([
      ['not even its own engine is seen to have it', async () => null, 'claude · not seen who has the conversation open'],
      ['the look fails', async () => { throw Object.assign(new Error('/fixture/private'), { code: 'EIO' }) }, 'who has the conversation open not read · '],
    ])('it can\'t be told who has the conversation open, as %s: it is switched, and the log says so', async (_, elsewhere, line) => {
      const id = await offeredOne()
      real.elsewhere = elsewhere
      await tap(id)
      await isMoved()
      expect(logged.filter((each) => each.includes(line)).length).toBeGreaterThan(0)
      expect(logged.join()).not.toContain('/fixture/private')
    })

    it('a refusal that was read goes as it is dismissed', async () => {
      const id = await offeredOne()
      doing = { ...IDLE, state: 'draft' }
      await tap(id)
      await soon(() => expect(last()).toMatchObject({ why: 'draft' }))
      expect(await pick({ stop: id, action: 'dismiss' })).toEqual({ ok: true })
      expect([service.published.at(-1), await choices(service)]).toEqual([['one', {}], []])
    })

    it('one that went back, with its engine ended and started on the way, can be asked for again', async () => {
      const id = await offeredOne()
      instead = [async () => { moves(join(places(), 'work')); return { ran: 'old', sessionId: SESSION } }]
      await tap(id)
      await soon(() => expect(last()).toMatchObject({ show: 'refused', why: 'went_back', stop: id }))
      expect(await choices(service)).toHaveLength(1)
      await tap(id)
      await isMoved()
    })

    it('a new limit after a refusal is a new choice', async () => {
      const id = await offeredOne()
      doing = { ...IDLE, state: 'draft' }
      await tap(id)
      await soon(() => expect(last()).toMatchObject({ why: 'draft' }))
      appendFileSync(path, refused(at + 2_000))
      service.tell({ kind: 'running', session: agent })
      await soon(() => expect(last()).toMatchObject({ show: 'choice', to: idOf('spare') }))
      expect(last().stop).not.toBe(id)
    })

    it('a limit it meets in the next account before the switch is over is a new choice', async () => {
      let met = 0
      const id = await offeredOne({ door: door({
        restart: async (ask) => { moves(ask.home); return { ran: 'new', sessionId: ask.sessionId } },
        say: async () => {
          met = Date.now()
          appendFileSync(agent.transcriptPath!, refused(met))
          await settled()
          return 'taken'
        },
      }) })
      await tap(id)
      await soon(() => expect(last()).toMatchObject({ from: idOf('spare') }))
      expect(last().stop).not.toBe(id)
    })

    it('a conversation its lab refuses there, with the agent still there, can go back', async () => {
      const id = await offeredOne()
      // Claude Code's account screen.
      instead = [async () => { moves(join(places(), 'spare')); doing = { state: 'asks', dialog: 'account', commands: 0 }; return { ran: 'new', sessionId: SESSION } }]
      await tap(id)
      await soon(() => expect(last()).toMatchObject({ show: 'refused', why: 'lab_refused', from: idOf('work') }))
      expect(await choices(service)).toEqual([])
      doing = IDLE
      expect(await pick({ stop: id, action: 'back' })).toEqual({ ok: true })
      await isMoved()
      expect([restarts.at(-1)!.home, said]).toEqual([join(places(), 'work'), []])
    })

    describe('to an account whose login no longer works there (#6030)', () => {
      /** The last line Claude Code 2.1.357 wrote [at] as its renewal was refused (accounts/stops.spec.ts). */
      const expired = (at: number): string => {
        const last = readFileSync(new URL('../accounts/__fixtures__/stops/claude-2.1.357-login-expired.jsonl', import.meta.url), 'utf8').trim().split('\n').at(-1)!
        return `${JSON.stringify({ ...JSON.parse(last), timestamp: new Date(at).toISOString() })}\n`
      }
      const spare = async (): Promise<Json> => (await list(service)).accounts.find((row: Json) => row.id === idOf('spare'))
      const marks = () => [...createAccountStore(join(root, 'data'), { now: Date.now, home }).needsSignIn('claude')]
      /** Tapped to `spare`, or with the automatic setting on switched there by itself, where the message to go on is refused as
       *  Claude Code's renewal was. */
      async function refusedThere(): Promise<string> {
        const over: Partial<AccountsDeps> = { door: door({
          look: async () => doing, settled: async () => doing,
          restart: async (ask) => { restarts.push(ask); moves(ask.home); return { ran: 'new', sessionId: ask.sessionId } },
          say: async (_id, text) => {
            said.push(text)
            if (said.length === 1) appendFileSync(agent.transcriptPath!, expired(Date.now()))
            return 'taken'
          },
        }) }
        // With the setting on, the switch goes at once: its row may be past the offer by the time it is looked at.
        if (switchOn) {
          begin(over)
          stop(service)
        } else await tap(await offeredOne(over))
        await soon(() => expect(last()).toMatchObject({ show: 'refused', why: 'login_expired' }))
        return service.published[0][1].accountState.stop
      }

      it('with the automatic setting on and no other account to go on to, stays there all the same', async () => {
        switchOn = true
        const id = await refusedThere()
        expect([last(), restarts.length]).toEqual([{ show: 'refused', why: 'login_expired', stop: id, from: idOf('work'), to: idOf('spare') }, 1])
        expect(counted.filter((metric) => metric.startsWith('account_switch_'))).toEqual(['account_switch_claude_auto_refused', 'account_switch_refused_login_expired'])
      })

      it('stays there, its row says to sign in there, the dials hear of it, and it counts as refused', async () => {
        const id = await refusedThere()
        expect(last()).toEqual({ show: 'refused', why: 'login_expired', stop: id, from: idOf('work'), to: idOf('spare') })
        expect(restarts).toHaveLength(1)
        expect((await service.ask('accounts_choices')).refused).toEqual([{
          agentId: 'one', engine: 'claude', state: last(), from: 'Account 1', to: 'Account 2',
        }])
        expect(counted.filter((metric) => metric.startsWith('account_switch_'))).toEqual(['account_switch_claude_tap_refused', 'account_switch_refused_login_expired'])
        for (const metric of counted) expect(PRODUCT_USAGE_ACCOUNT_METRICS).toContain(metric)
        expect([(await spare()).state, marks()]).toEqual(['out', [idOf('spare')]])
        expect(logged.join('\n')).not.toMatch(new RegExp(`example|${Y}|accounts-service-`))
      })

      it('goes on once that account is signed in to again, and its row clears', async () => {
        await refusedThere()
        signInOver(join(places(), 'spare'), true, 'claude')
        await soon(() => expect(said).toEqual([said1, said1]))
        await soon(() => expect(last()).toBeUndefined())
        expect([(await spare()).state, marks(), (await service.ask('accounts_choices')).refused]).toEqual(['in', [], []])
      })

      it('after a restart its row is back, with no count or dial again, and the sign-in tells it to go on once', async () => {
        await refusedThere()
        const counts = counted.length, again: string[] = []
        // The service as it starts again. The one before it goes on in this test, and hears of the sign-in too: what it says is
        // none of this one's.
        begin({ door: door({ look: async () => doing, say: async (_id, text) => { again.push(text); return 'taken' } }) })
        service.tell({ kind: 'running', session: agent })
        await soon(() => expect(last()).toEqual({ show: 'refused', why: 'login_expired', to: idOf('spare') }))
        expect(counted.slice(counts).filter((metric) => metric.startsWith('account_switch_'))).toEqual([])
        signInOver(join(places(), 'spare'), true, 'claude')
        await soon(() => expect(last()).toBeUndefined())
        await soon(() => expect(again).toEqual([said1]))
        await settled()
        expect([again, marks()]).toEqual([[said1], []])
      })

      it('works again once a turn there works', async () => {
        await refusedThere()
        await soon(() => expect(turns.agentIds).toEqual(['one']))
        appendFileSync(agent.transcriptPath!, `${JSON.stringify({ type: 'user', isSidechain: false, timestamp: new Date().toISOString(), message: { role: 'user', content: 'go on' } })}\n`)
        appendFileSync(agent.transcriptPath!, `${JSON.stringify({ type: 'assistant', isSidechain: false, timestamp: new Date().toISOString(), message: { role: 'assistant', content: [{ type: 'text', text: 'Done.' }] } })}\n`)
        turns.end('one')
        await soon(() => expect(marks()).toEqual([]))
        await soon(() => expect(last()).toBeUndefined())
        expect([(await spare()).state, said]).toEqual(['in', [said1]])
      })
    })

    describe('and is counted once', () => {
      /** Every switch, as its end: the offer before it has a count of its own. */
      const ends = () => counted.filter((metric) => metric.startsWith('account_switch_'))

      it('as it is done', async () => {
        const id = await offeredOne()
        await pick({ stop: id, action: 'switch', to: idOf('spare') })
        await isMoved()
        await soon(() => expect(ends()).toEqual(['account_switch_claude_tap_done']))
        // A tap too late, and the end of its first turn there.
        await pick({ stop: id, action: 'switch', to: idOf('spare') })
        turns.end('one')
        await settled()
        expect(ends()).toEqual(['account_switch_claude_tap_done'])
      })

      // And by why it was refused, the same names on every engine and for whoever asked (#5993).
      it.each<[string, string, string, () => void]>([
        ['refused', 'refused', 'draft', () => { doing = { ...IDLE, state: 'draft' } }],
        ['refused as it asks (#6023)', 'refused', 'asks', () => { doing = { ...IDLE, state: 'asks', dialog: 'permission' } }],
        ['refused for nothing read', 'refused', 'not_ready', () => { doing = { ...IDLE, state: 'unknown' } }],
        ['went back', 'went_back', 'went_back', () => { instead = [async () => { moves(join(places(), 'work')); return { ran: 'old', sessionId: SESSION } }] }],
        ['the lab refused it', 'server_refused', 'lab_refused', () => {
          instead = [async () => { moves(join(places(), 'spare')); doing = { state: 'asks', dialog: 'account', commands: 0 }; return { ran: 'new', sessionId: SESSION } }]
        }],
      ])('as it %s', async (_, end, why, happens) => {
        const id = await offeredOne()
        happens()
        await pick({ stop: id, action: 'switch', to: idOf('spare') })
        await soon(() => expect(last()).toMatchObject({ show: 'refused', why }))
        await soon(() => expect(ends()).toEqual([`account_switch_claude_tap_${end}`, `account_switch_refused_${why}`]))
        for (const metric of ends()) expect(PRODUCT_USAGE_ACCOUNT_METRICS).toContain(metric)
      })

      it('at a limit menu that no form knows: the menu once more, by one fixed name (#6023)', async () => {
        const asks = async (): Promise<Look> => ({ ...IDLE, state: 'asks' })
        const id = await offeredOne({ door: door({ closeLimitMenu: async () => 'unknown', look: asks, settled: asks }) })
        await pick({ stop: id, action: 'switch', to: idOf('spare') })
        await soon(() => expect(last()).toMatchObject({ show: 'refused', why: 'asks' }))
        await soon(() => expect(ends()).toHaveLength(2))
        expect(counted.filter((metric) => metric.includes('limit_menu'))).toEqual(['account_limit_menu_unknown'])
        expect(PRODUCT_USAGE_ACCOUNT_METRICS).toContain('account_limit_menu_unknown')
      })

      it('a second tap while it is under way, a stale one and a Wait count nothing', async () => {
        let go!: () => void
        const open = new Promise<void>((resolve) => { go = resolve })
        const id = await offeredOne()
        instead = [async () => { await open; moves(join(places(), 'spare')); return { ran: 'new', sessionId: SESSION } }]
        await pick({ stop: id, action: 'switch', to: idOf('spare') })
        await soon(() => expect(restarts).toHaveLength(1))
        expect(await pick({ stop: id, action: 'switch', to: idOf('spare') })).toEqual({ error: 'ALREADY' })
        expect(await pick({ stop: 'x', action: 'switch', to: idOf('spare') })).toEqual({ error: 'STALE_STOP' })
        expect(await pick({ stop: 'x', action: 'wait' })).toEqual({ error: 'STALE_STOP' })
        expect(ends()).toEqual([])
        go()
        await soon(() => expect(ends()).toEqual(['account_switch_claude_tap_done']))
      })

      it('with a name the counters have, and no id, name or folder', async () => {
        const id = await offeredOne()
        await pick({ stop: id, action: 'switch', to: idOf('spare') })
        await soon(() => expect(ends()).toHaveLength(1))
        for (const metric of counted) expect(PRODUCT_USAGE_ACCOUNT_METRICS).toContain(metric)
      })
    })

    it('a core that can\'t: UNSUPPORTED, for a choice and for one picked by name', async () => {
      let can = true
      const id = await offeredOne({ door: door({ moves: async () => can }) })
      can = false
      expect(await tap(id)).toEqual({ error: 'UNSUPPORTED' })
      expect(await pick({ to: idOf('spare') })).toEqual({ error: 'UNSUPPORTED' })
    })

    it('picked by name, at no limit: it moves with no message', async () => {
      writeFileSync(path, refused(at).split('\n').filter((line) => !line.includes('isApiErrorMessage')).join('\n'))
      begin().tell({ kind: 'running', session: agent })
      expect(await pick({ to: idOf('spare') })).toEqual({ state: 'moving' })
      await isMoved()
      expect([restarts.map(({ home: to }) => to), said]).toEqual([[join(places(), 'spare')], []])
      // Too late: it has moved.
      expect(await pick({ action: 'cancel' })).toEqual({ error: 'NOT_FOUND' })
    })

    it('picked by name at work: it waits for the turn\'s end, and can be cancelled', async () => {
      writeFileSync(path, '')
      doing = { ...IDLE, state: 'working' }
      begin().tell({ kind: 'running', session: agent })
      await pick({ to: idOf('spare') })
      await soon(() => expect([last()?.show, turns.agentIds]).toEqual(['waiting', ['one']]))
      expect(await pick({ action: 'cancel' })).toEqual({ ok: true })
      expect(service.published.at(-1)).toEqual(['one', {}])
      expect(await pick({ action: 'cancel' })).toEqual({ error: 'NOT_FOUND' })
      await pick({ to: idOf('spare') })
      await soon(() => expect(last()?.show).toBe('waiting'))
      doing = IDLE
      turns.end('one')
      await isMoved()
      expect(restarts).toHaveLength(1)
    })

    describe('and the person says Now', () => {
      /** Esc pressed in its pane: the turn stops, and it rests. */
      let pressed: number
      /** The restarts where it is. */
      let cut: number
      /** The background commands it runs, those of them that outlive the switch, and whether the new engine starts. */
      let running: number, outlives: number, starts: boolean
      beforeEach(() => { pressed = 0; cut = 0; running = 2; outlives = 0; starts = true })
      /** An engine that began at [at], as `ps` says it. */
      const processOf = (at: number): NonNullable<AgentView['processIdentity']> => {
        const [day, month, date, year, time] = new Date(at).toString().split(' ')
        return { pid: 4242, executable: '/bin/claude', startMarker: `${day} ${month} ${date} ${time} ${year}` }
      }
      const labelled = async (): Promise<void> => {
        for (const [name, label] of [['work', 'Personal'], ['spare', 'Work']]) {
          await service.ask('accounts_update', { engine: 'claude', action: 'rename', id: idOf(name), name: label })
        }
      }
      /** At work, with two background commands, and switched to `spare` once its turn ends. */
      const waits = async (over: Partial<AccountsDeps> = {}, counted: Partial<AccountState> = { commands: 2 }): Promise<void> => {
        writeFileSync(path, '')
        doing = { ...IDLE, state: 'working' }
        begin({
          background: async () => { const lines = ['a', 'b'].slice(0, running); return { count: running, lines, left: async () => lines.map((_, n) => n < outlives) } },
          door: door({
            look: async () => doing, settled: async () => doing, say: async (_id, text) => { said.push(text); return 'taken' },
            rested: (_row, signal) => doing.state === 'idle' ? Promise.resolve(doing)
              : new Promise((_, reject) => { signal.addEventListener('abort', () => { reject(signal.reason) }, { once: true }) }),
            interrupt: async () => {
              pressed++
              doing = { ...IDLE, commands: running }
              return 'taken'
            },
            // Its engine is another then, with none of its commands.
            restartHere: async ({ sessionId }) => {
              cut++
              doing = IDLE
              running = 0
              if (agent.processIdentity) agent = { ...agent, processIdentity: { ...processOf(Date.now()), pid: 4243 } }
              return { ran: 'new', sessionId }
            },
            restart: async (ask) => {
              restarts.push(ask)
              doing = IDLE
              if (!starts) return { ran: 'old', sessionId: ask.sessionId }
              if (agent.processIdentity) agent = { ...agent, processIdentity: processOf(Date.now()) }
              moves(ask.home)
              return { ran: 'new', sessionId: ask.sessionId }
            },
          }), ...over,
        }).tell({ kind: 'running', session: agent })
        await pick({ to: idOf('spare') })
        await soon(() => expect(last()).toEqual({ show: 'waiting', from: idOf('work'), to: idOf('spare'), ...counted }))
      }

      it("where its commands can't be counted (Windows), its row says so, and Now stops its turn", async () => {
        await waits({ background: async () => null }, { uncounted: true })
        expect(await pick({ action: 'now', mayEnd: 0 })).toEqual({ ok: true })
        await soon(() => expect(pressed).toBe(1))
      })

      // Told to go on, and which commands stopped (#5926).
      it('its turn is stopped, it moves, and it is told to go on and which commands stopped: the row says nothing of it (#6380)', async () => {
        await waits()
        expect(await pick({ action: 'now', mayEnd: 2 })).toEqual({ ok: true })
        await isMoved()
        await soon(() => expect(said).toHaveLength(1))
        expect(service.published.some(([, { accountState }]) => accountState?.show === 'moved')).toBe(false)
        expect([pressed, restarts.map(({ commandsMayEnd }) => commandsMayEnd), said]).toEqual([1, [2], [`${said1} ${stoppedLine('`a`, `b`')}`]])
        expect(await pick({ action: 'now', mayEnd: 0 })).toEqual({ error: 'NOT_FOUND' })
      })

      it("a command that didn't stop is on the row until the person dismisses it or the next switch", async () => {
        const left = { show: 'moved', from: idOf('work'), to: idOf('spare'), stoppedTurn: true, commands: 2, survivors: 1 }
        const outlived = { background: async () => ({ count: 2, lines: ['a', 'b'], left: async () => [true, false] }) }
        await waits(outlived)
        await pick({ action: 'now', mayEnd: 2 })
        await soon(() => expect(last()).toEqual(left))
        expect(await pick({ action: 'dismissLeft' })).toEqual({ ok: true })
        expect(service.published.at(-1)).toEqual(['one', {}])
        expect(await pick({ action: 'dismissLeft' })).toEqual({ error: 'NOT_FOUND' })
      })

      it("and an agent's --now as well switch it once", async () => {
        running = 0
        await waits({}, {})
        await labelled()
        const [tapped, asked] = await Promise.all([
          pick({ action: 'now', mayEnd: 0 }), service.ask('accounts_switch', { agentId: 'one', label: 'Work', by: 'agent', now: true }),
        ])
        expect([tapped, asked]).toEqual([{ ok: true }, { state: 'done', account: 'Work', from: 'Personal', stoppedTurn: true }])
        expect([pressed, restarts.length]).toEqual([1, 1])
      })

      // #6398: whoever says `stopsWork` was told that all of its work stops.
      describe('at a place that says that all of its work stops', () => {
        const straight = (over: Json = {}): Promise<Json> => pick({ action: 'now', mayEnd: 0, stopsWork: true, ...over })
        // Not of just now: `ps` says the start of the engine after it in whole seconds.
        const waited = (content: string) => (): void => {
          appendFileSync(path, `${JSON.stringify({ type: 'queue-operation', operation: 'enqueue', timestamp: new Date(Date.now() - MINUTE).toISOString(), sessionId: SESSION, content })}\n`)
        }

        it.each<[string, () => void, object | undefined]>([
          ['nothing after a smooth move, though two commands stopped', () => {}, undefined],
          ['the command that did not stop', () => { outlives = 1 }, { show: 'moved', to: '', survivors: 1 }],
          ['that a waiting message was lost', waited('look [Image #1]'), { show: 'moved', to: '', messageLost: true }],
          ['that a waiting command was not run', waited('/compact Image'), { show: 'moved', to: '', commandNotRun: true }],
          ['that it is back on the old account, and what was stopped', () => { starts = false }, { show: 'refused', why: 'went_back', from: '', commands: 2 }],
        ])('it moves at once, with no Esc, and its row says %s', async (_, given, says) => {
          agent = { ...agent, processIdentity: processOf(Date.now() - HOUR) }
          await waits()
          given()
          expect(await straight()).toEqual({ ok: true })
          await soon(() => expect([pressed, cut, restarts]).toEqual([0, 1, [expect.objectContaining({ home: join(places(), 'spare') })]]))
          await soon(() => expect(said).toEqual([expect.stringContaining(said1)]))
          await soon(() => expect(logged.filter((line) => /switch · \w+ · (done|went_back)/.test(line))).toHaveLength(1))
          await soon(() => {
            if (!says) expect(last()).toBeUndefined()
            else expect(last()).toMatchObject({ ...says, ...'to' in says ? { to: idOf('spare') } : { from: idOf('work') } })
          })
          expect(logged.join('\n')).not.toMatch(/Image|compact|`a`/)
        })

        it('its consent is true or no request, is for a Now alone, and is no guest\'s', async () => {
          await waits()
          for (const over of [{ stopsWork: 'yes' }, { stopsWork: false }]) expect(await straight(over)).toEqual({ error: 'INVALID_REQUEST' })
          expect(await pick({ to: idOf('spare'), stopsWork: true })).toEqual({ error: 'INVALID_REQUEST' })
          const guest = { local: false, owner: false, guest: 'kim@example.invalid' }
          expect(await service.ask('accounts_switch', { agentId: 'one', action: 'now', mayEnd: 0, stopsWork: true }, guest)).toEqual({ error: 'OWNER_REQUIRED' })
          expect([pressed, restarts, last()?.show]).toEqual([0, [], 'waiting'])
        })

        it.each<[string, Partial<AccountsDeps>, Partial<AccountState>, Json]>([
          ['two commands', {}, { commands: 2 }, { commands: 2 }], ["commands that can't be counted (Windows)", { background: async () => null }, { uncounted: true }, {}],
        ])("an agent's --now, with %s, is refused before its turn is stopped, and the person's goes", async (_, over, counted, more) => {
          await waits(over, counted)
          await labelled()
          const ask = (by: string, field: Json = {}): Promise<Json> => service.ask('accounts_switch', { agentId: 'one', label: 'Work', by, now: true, ...field })
          for (const field of [{}, { stopsWork: true }]) expect(await ask('agent', field)).toEqual({ error: 'COMMANDS', account: 'Work', from: 'Personal', ...more })
          expect([pressed, restarts, said, last()?.show]).toEqual([0, [], [], 'waiting'])
          expect(await ask('tap', { stopsWork: true })).toMatchObject({ state: 'done', account: 'Work', from: 'Personal' })
          expect([pressed, cut, restarts.length]).toEqual([0, 1, 1])
        })
      })

      it("is no guest's, nor for a guest's agent, and with no switch is none", async () => {
        await waits()
        expect(await pick({ action: 'now', mayEnd: -1 })).toEqual({ error: 'INVALID_REQUEST' })
        const guest = { local: false, owner: false, guest: 'kim@example.invalid' }
        expect(await service.ask('accounts_switch', { agentId: 'one', action: 'now', mayEnd: 2 }, guest)).toEqual({ error: 'OWNER_REQUIRED' })
        service.tell({ kind: 'running', session: { ...agent, guest: 'kim@example.invalid' } })
        expect(await pick({ action: 'now', mayEnd: 2 })).toEqual({ error: 'NOT_YOURS' })
        expect(await pick({ agentId: 'two', action: 'now', mayEnd: 2 })).toEqual({ error: 'NOT_FOUND' })
        expect(pressed).toBe(0)
      })
    })

    it('one that waits goes on once the agent is there again, as after a start of the core', async () => {
      writeFileSync(path, '')
      doing = { ...IDLE, state: 'working' }
      begin().tell({ kind: 'running', session: agent })
      await pick({ to: idOf('spare') })
      await soon(() => expect(last()?.show).toBe('waiting'))
      const { active } = agent
      agent = { ...agent, active: false }
      doing = IDLE
      service.tell({ kind: 'ended', agentId: 'one' })
      reconnect()
      await settled()
      expect(restarts).toEqual([])
      agent = { ...agent, active }
      service.tell({ kind: 'running', session: agent })
      await isMoved()
    })

    it('picked by name at a question, it goes once the person answered that', async () => {
      writeFileSync(path, '')
      doing = { ...IDLE, state: 'asks' }
      begin().tell({ kind: 'running', session: agent })
      await pick({ to: idOf('spare') })
      await soon(() => expect([last()?.show, turns.agentIds]).toEqual(['waiting', ['one']]))
      doing = IDLE
      turns.answered('one')
      await isMoved()
    })

    it('the ends of turns are heard first of those that wait, then of the last ones', async () => {
      doing = { ...IDLE, state: 'working' }
      const names = ['two', 'one'], all = names.map((agentId, i) => {
        const at = join(folder('work/projects/p'), `${SESSION.slice(0, -1)}${i + 1}.jsonl`)
        writeFileSync(at, '')
        return row({ agentId, sessionId: `${SESSION.slice(0, -1)}${i + 1}`, transcriptPath: at })
      })
      begin({ rows: async () => all, door: door({ look: async ({ agentId }) => agentId === 'two' ? IDLE : doing, settled: async () => doing }) })
      for (const session of all) service.tell({ kind: 'running', session })
      await service.ask('accounts_switch', { agentId: 'one', to: idOf('spare') })
      await soon(() => expect(last()?.show).toBe('waiting'))
      await service.ask('accounts_switch', { agentId: 'two', to: idOf('spare') })
      await soon(() => expect(turns.agentIds).toEqual(['one', 'two']))
      // The other is on its way: it is over before the next case.
      await soon(() => expect(service.published.filter(([id]) => id === 'two').at(-1)?.[1].accountState?.show).not.toBe('moving'))
    })

    it('one whose agent was closed on the way leaves no choice behind', async () => {
      const id = await offeredOne()
      instead = [async () => { service.tell({ kind: 'ended', agentId: 'one' }); agent = { ...agent, active: false }; return { ran: 'none' } }]
      await tap(id)
      await soon(() => expect(logged).toContain('[accounts] claude switch · tap · went_back · stopped'))
      expect(await choices(service)).toEqual([])
    })

    // An added account with System default's sign-in: its agents leave it, by name or by the Desktop's pick, so it can be
    // removed (#5893). The one it is on is its folder, not its login.
    it.each([
      // As `harness switch <agent> --account 'System default'` asks it, from a terminal.
      ['by its label', () => service.ask('accounts_switch', { agentId: 'one', label: 'System default', by: 'tap' })],
      ['picked in an app', () => pick({ to: idOf('claude default') })],
    ])('to another account of the same sign-in moves it %s, and the account it left can be removed', async (_, ask) => {
      writeFileSync(path, 'hello\n')
      people = { 'claude default': signedIn(X), work: signedIn(X), spare: signedIn(Y) }
      usage = { 'claude default': { key: X, windows: [room(20)] }, work: { key: X, windows: [room(20)] }, spare: { key: Y, windows: [room(20)] } }
      begin().tell({ kind: 'running', session: agent })
      expect(await ask()).toMatchObject({ state: expect.stringMatching(/^(moving|done)$/) })
      await isMoved()
      expect(restarts.map(({ home: to, sessionId }) => [to, sessionId])).toEqual([[null, SESSION]])
      expect(readFileSync(join(home, '.claude', 'projects', 'p', `${SESSION}.jsonl`), 'utf8')).toBe('hello\n')
      // No agent holds it now. Its sign-out is folders.spec's: here its folder is gone, which wants none.
      rmSync(join(places(), 'work'), { recursive: true })
      expect(await service.ask('accounts_remove', { id: idOf('work') })).toEqual({ ok: true })
    })

    it('to another account of the same sign-in, at its limit, is refused: the limit is the login\'s', async () => {
      people = { 'claude default': signedIn(X), work: signedIn(X), spare: signedIn(Y) }
      await offeredOne()
      expect(await pick({ to: idOf('claude default') })).toEqual({ error: 'REFUSED', why: 'no_room', resetsAt: resets() })
      expect(restarts).toEqual([])
    })

    it('an account that an agent is on its way to is in use', async () => {
      let go!: () => void
      const open = new Promise<void>((resolve) => { go = resolve })
      const id = await offeredOne()
      instead = [async () => { await open; moves(join(places(), 'spare')); return { ran: 'new', sessionId: SESSION } }]
      await tap(id)
      await soon(() => expect(restarts).toHaveLength(1))
      expect(await service.ask('accounts_remove', { id: idOf('spare') })).toEqual({ error: 'IN_USE', agents: ['one'] })
      expect(counted).toContain('account_remove_claude_in_use')
      go()
      await isMoved()
    })

    it('System default, while an agent is on its way to it, is in use and not counted: it is no added account', async () => {
      let go!: () => void
      const open = new Promise<void>((resolve) => { go = resolve })
      people['claude default'] = signedIn(W)
      await offeredOne()
      instead = [async () => { await open; moves(null); return { ran: 'new', sessionId: SESSION } }]
      const asked = pick({ to: idOf('claude default') })
      await soon(() => expect(restarts).toHaveLength(1))
      expect(await service.ask('accounts_remove', { id: idOf('claude default') })).toEqual({ error: 'IN_USE', agents: ['one'] })
      expect(counted.filter((name) => name.startsWith('account_remove_'))).toEqual([])
      go()
      expect(await asked).toEqual({ state: 'moving' })
      await isMoved()
    })

    it('an account is none to go to while it is being taken off', async () => {
      let begun!: () => void, go!: () => void
      const leaving = new Promise<void>((resolve) => { begun = resolve }), gone = new Promise<void>((resolve) => { go = resolve })
      writeFileSync(path, '')
      begin({ door: door({ endSignIn: async () => { begun(); await gone } }) })
      service.tell({ kind: 'running', session: agent })
      const { account } = await service.ask('accounts_add', { engine: 'claude', creationId: 'c1' })
      people[basename(account.home)] = signedIn('e'.repeat(64))
      const removed = service.ask('accounts_remove', { id: account.id })
      await leaving
      expect(await pick({ to: account.id })).toEqual({ error: 'REFUSED', why: 'signed_out' })
      expect(restarts).toEqual([])
      go()
      await removed
    })

    it('one picked by name that was refused goes by its Wait too', async () => {
      writeFileSync(path, '')
      let first = true
      begin({ door: door({ look: async () => { const its = first ? IDLE : { ...IDLE, state: 'draft' as const }; first = false; return its } }) })
      service.tell({ kind: 'running', session: agent })
      expect(await pick({ to: idOf('spare') })).toEqual({ state: 'moving' })
      await soon(() => expect(last()).toMatchObject({ show: 'refused', why: 'draft' }))
      expect(await pick({ action: 'cancel' })).toEqual({ ok: true })
      expect(service.published.at(-1)).toEqual(['one', {}])
    })

    // The copy has the old account's stop as its last turn, at a place that this process never read.
    it('one that was being sent back as the service ended, and isn\'t known to be there at first, has its choice again in the end', async () => {
      writeFileSync(path, refused(at))
      const stopId = stopIn('claude', 'one', refused(at).split('\n'), null)!.stop!.id, there = row()
      agent = row({ launch: { state: 'ready', home: { home: null, transcriptPath: 'x' } } as never })
      writeFileSync(join(root, 'data', 'accounts-state.json'), JSON.stringify({ v: 1, switches: [{
        agentId: 'one', engine: 'claude', stop: stopId, from: idOf('work'), to: idOf('spare'), by: 'tap', named: false, self: false, mayEnd: 0,
        step: 'restarting', said: true, creationId: 'c', inputId: 'program:i', at: Date.now(),
      }] }), { mode: 0o600 })
      const later = join(folder('work/projects/p'), `${SESSION.slice(0, -1)}2.jsonl`)
      writeFileSync(later, refused(at + 1_000))
      const two = row({ agentId: 'two', sessionId: `${SESSION.slice(0, -1)}2`, transcriptPath: later })
      const one = () => service.published.findLast(([id]) => id === 'one')?.[1].accountState
      let look!: () => void, asked = 0
      const looked = new Promise<void>((resolve) => { look = resolve })
      // What the switch asks first, once the service looked at them all.
      begin({ rows: async () => { if (asked++) await looked; return [agent, two] } })
      for (const session of [agent, two]) service.tell({ kind: 'running', session })
      // All that the first agent's stop sets off is over by the second's choice.
      await soon(() => expect(service.published.map(([id, { accountState }]) => [id, accountState.show])).toContainEqual(['two', 'choice']))
      look()
      await soon(() => expect(one()).toMatchObject({ show: 'refused', why: 'unsure' }))
      agent = there
      service.tell({ kind: 'running', session: agent })
      await soon(() => expect(one()).toMatchObject({ show: 'refused', why: 'went_back' }))
      await soon(async () => expect((await choices(service)).map(({ agentId }) => agentId).sort()).toEqual(['one', 'two']))
    })

    it.each<[string, string, object | undefined]>([
      ['it is there: the stop is the old account\'s, and cools no other', 'spare', undefined],
      ['it is back: the choice is there again', 'work', { show: 'refused', why: 'went_back' }],
    ])('one that was being restarted as the service ended, and %s', async (_, on, shown) => {
      const to = join(places(), on, 'projects', 'p', `${SESSION}.jsonl`)
      mkdirSync(dirname(to), { recursive: true })
      for (const each of [path, to]) writeFileSync(each, refused(at))
      const stopId = stopIn('claude', 'one', refused(at).split('\n'), null)!.stop!.id
      agent = row({ claudeHome: join(places(), on), transcriptPath: to })
      writeFileSync(join(root, 'data', 'accounts-state.json'), JSON.stringify({ v: 1, switches: [{
        agentId: 'one', engine: 'claude', stop: stopId, from: idOf('work'), to: idOf('spare'), by: 'tap', named: false, self: false, mayEnd: 0,
        step: 'restarting', said: on === 'work', creationId: 'c', inputId: 'program:i', at: Date.now(),
      }] }), { mode: 0o600 })
      let core!: () => void
      const connected = new Promise<void>((resolve) => { core = resolve })
      let look!: () => void
      const looked = new Promise<void>((resolve) => { look = resolve })
      const later = join(folder('work/projects/p'), `${SESSION.slice(0, -1)}2.jsonl`)
      writeFileSync(later, refused(at + 1_000))
      const two = row({ agentId: 'two', sessionId: `${SESSION.slice(0, -1)}2`, transcriptPath: later })
      let asked = 0
      begin({
        connected,
        // What the switch asks first, once the service looked at them all: where the agent is, or what it does there.
        rows: async () => { if (asked++ && on === 'work') await looked; return [agent, two] },
        door: door({ look: async ({ agentId }) => { if (agentId === 'one' && on === 'spare') await looked; return IDLE } }),
      })
      for (const session of [agent, two]) service.tell({ kind: 'running', session })
      core()
      // The other agent stopped after it: once that one has its choice, all that this stop sets off is over too, and the switch
      // doesn't know yet where its agent is.
      await soon(() => expect(service.published.map(([id, { accountState }]) => [id, accountState.show])).toContainEqual(['two', 'choice']))
      look()
      await soon(() => {
        expect(service.published.findLast(([id]) => id === 'one')?.[1].accountState).toEqual(shown && expect.objectContaining(shown))
        if (!shown) expect(logged).toContain('[accounts] claude switch · tap · done')
      })
      const cooled = JSON.parse(readFileSync(join(root, 'data', 'accounts-state.json'), 'utf8')).cooldowns as { key: string }[]
      expect((cooled ?? []).filter(({ key }) => key === Y)).toEqual([])
      if (on === 'work') await soon(async () => expect(await choices(service)).toHaveLength(2))
    })

    it.each<[string, () => void, Json, Json]>([
      ['the account it is on', () => {}, { to: 'work' }, { error: 'ALREADY_ON' }],
      ['no account of this computer', () => {}, { to: 'stranger' }, { error: 'NOT_FOUND' }],
      ['an agent that is no more', () => {}, { agentId: 'gone' }, { error: 'NOT_FOUND' }],
      ['a stopped one', () => { agent = row({ active: false }) }, {}, { error: 'NOT_FOUND' }],
      ['a guest\'s', () => { agent = row({ guest: 'guest@example.invalid' }) }, {}, { error: 'NOT_YOURS' }],
      ['another engine\'s', () => { agent = row({ engine: 'hermes' }) }, {}, { error: 'NO_ACCOUNTS' }],
      ['one on another model than the account\'s', () => { agent = row({ grid: { model: 'qwen' } as never }) }, {}, { error: 'NO_ACCOUNTS' }],
      ['one on another provider', () => { agent = row({ gateway: 'ori' as never }) }, {}, { error: 'NO_ACCOUNTS' }],
      ['one on an API key', () => { people.work = { state: 'apiKey' } }, {}, { error: 'NO_ACCOUNTS' }],
      ['one with background commands', () => { doing = { ...IDLE, commands: 2 } }, {}, { error: 'REFUSED', why: 'commands', commands: 2 }],
      ['an account that is signed out', () => { people.spare = { state: 'out' } }, {}, { error: 'REFUSED', why: 'signed_out' }],
    ])('picked by name, %s: says so, and nothing is started', async (_, given, payload, answer) => {
      writeFileSync(path, refused(at))
      given()
      const its = begin()
      await isUp(its)
      expect(await pick({ to: idOf('spare'), ...payload, ...(payload.to ? { to: idOf(payload.to) } : {}) })).toEqual(answer)
      expect([restarts, its.published]).toEqual([[], []])
    })

    it('picked by name twice is one switch', async () => {
      writeFileSync(path, '')
      doing = { ...IDLE, state: 'working' }
      begin().tell({ kind: 'running', session: agent })
      await pick({ to: idOf('spare') })
      expect(await pick({ to: idOf('spare') })).toEqual({ error: 'ALREADY' })
    })

    it('a core that does not say whether it can is asked to, and answers then', async () => {
      const id = await offeredOne({ door: door({
        moves: async () => { throw Object.assign(new Error('x'), { code: 'EMADEUP' }) }, restart: async () => ({ refused: 'unsupported' }),
      }) })
      expect(await tap(id)).toEqual({ ok: true })
      await soon(() => expect(last()).toMatchObject({ show: 'refused', why: 'went_back' }))
    })

    it('the line goes at the end of a turn whose conversation can\'t be read, and with its agent', async () => {
      // Unsure, which is the line that stays until then.
      const id = await offeredOne({ door: door({
        restart: async (ask) => { moves(ask.home); return { ran: 'new', sessionId: ask.sessionId } }, say: async () => 'rejected',
      }) })
      await tap(id)
      await soon(() => expect([last(), turns.agentIds]).toEqual([expect.objectContaining({ show: 'moved', why: 'unsure' }), ['one']]))
      rmSync(agent.transcriptPath!)
      turns.end('one')
      await soon(() => expect(service.published.at(-1)).toEqual(['one', {}]))
      const said = service.published.length
      service.tell({ kind: 'ended', agentId: 'one' })
      turns.end('one')
      await settled()
      expect(service.published).toHaveLength(said)
    })

    it('a daemon that follows no agent, or lists none, is one line each, and the switch is made', async () => {
      const id = await offeredOne({ local: undefined })
      await tap(id)
      await isMoved()
      await soon(() => expect(logged.filter((line) => line.includes('turns not followed'))).toHaveLength(1))
      begin({ rows: async () => { throw Object.assign(new Error('x'), { code: 'EMADEUP' }) } })
      reconnect()
      await soon(() => expect(logged.filter((line) => line.includes('switches not gone on with'))).toHaveLength(1))
    })

    it('picked by name, an account at its limit: says until when', async () => {
      writeFileSync(path, refused(at))
      usage.spare = { key: Y, windows: [room(100)] }
      begin({ door: door({ usage: async () => usage.spare }) })
      await isUp(service)
      expect(await pick({ to: idOf('spare') })).toEqual({ error: 'REFUSED', why: 'no_room', resetsAt: resets() })
    })

    it.each<Json>([
      {}, { agentId: 7, stop: 's', action: 'switch' }, { stop: 's' }, { stop: 7, action: 'switch' }, { stop: 's', action: 'fly' },
      { to: 7 }, { to: 'x', stop: 's' }, { to: 'x', mayEnd: 'yes' }, { to: 'x', mayEnd: -1 }, { to: 'x', mayEnd: 0.5 },
    ])('%j is no request', async (payload) => {
      begin()
      expect(await pick(payload)).toEqual({ error: 'INVALID_REQUEST' })
    })

    it('one that was under way as the service ended is settled as it starts, and again as the core is back', async () => {
      mkdirSync(join(places(), 'spare', 'projects', 'p'), { recursive: true })
      writeFileSync(path, refused(at))
      writeFileSync(join(places(), 'spare', 'projects', 'p', `${SESSION}.jsonl`), refused(at))
      agent = row({ claudeHome: join(places(), 'spare'), transcriptPath: join(places(), 'spare', 'projects', 'p', `${SESSION}.jsonl`) })
      writeFileSync(join(root, 'data', 'accounts-state.json'), JSON.stringify({ v: 1, switches: [{
        agentId: 'one', engine: 'claude', stop: null, from: idOf('work'), to: idOf('spare'), by: 'tap', named: true, self: false, mayEnd: 0,
        step: 'saying', said: false, creationId: 'c', inputId: 'program:i', at: Date.now(),
      }] }), { mode: 0o600 })
      let down = true
      begin({ rows: async () => { if (down) throw Object.assign(new Error('x'), { code: 'EMADEUP' }); return [agent] } })
      await soon(() => expect(logged.some((line) => line.includes('EMADEUP'))).toBe(true))
      expect(service.published).toEqual([])
      down = false
      reconnect()
      service.tell({ kind: 'running', session: agent })
      await isMoved()
      expect([restarts, said]).toEqual([[], []])
    })

    describe('and a tool asks what it runs on, and what happened to it', () => {
      const LIMIT = { window: '5h', resetsAt: expect.any(Number) }
      const ask = (payload: Json = {}, asker?: Asker, closed?: AbortSignal): Promise<Json> =>
        service.ask('accounts_list', { labels: true, agents: ['one'], ...payload }, asker, closed)

      it('a stop is in the answer at once, then in an ask that was held, and so is the switch that answers it, over a restart', async () => {
        begin()
        writeFileSync(path, '')
        service.tell({ kind: 'running', session: agent })
        expect(await ask()).toEqual({ labels: true, cursor: 0, agents: [{ id: 'one', account: 'Account 1' }], events: [] })
        const first = ask({ after: 0 })
        // Written just now: no look of the watch's own has come to it.
        appendFileSync(path, refused(at))
        expect(await ask()).toMatchObject({ agents: [{ id: 'one', account: 'Account 1', limit: { ...LIMIT, next: 'Account 2' } }] })
        const stop = { seq: 1, agentId: 'one', at, kind: 'limit', account: 'Account 1', limit: LIMIT }
        expect(await first).toMatchObject({ cursor: 1, events: [stop] })
        const second = ask({ after: 1 }, AWAY)
        await soon(() => expect(last()).toEqual(offered()))
        await tap(last().stop)
        const moved = { seq: 2, agentId: 'one', at: expect.any(Number), kind: 'switched', account: 'Account 2', from: 'Account 1', to: 'Account 2', by: 'tap' }
        expect(await second).toEqual({ labels: true, cursor: 2, agents: [{ id: 'one', account: 'Account 2', lastSwitch: moved }], events: [moved] })
        // The same stop, read again by a service that has just started, in both copies of the conversation.
        begin()
        service.tell({ kind: 'running', session: agent })
        expect(await ask({ agents: 'all', after: 900 })).toMatchObject({ cursor: 2, events: [stop, moved] })
        await ask()
        expect(await ask({ after: 0 })).toMatchObject({ cursor: 2, agents: [{ id: 'one', account: 'Account 2' }], events: [{ seq: 1 }, { seq: 2 }] })
      })

      // The core tells a row again at its next look at every agent alone, seconds after a hook said the agent's conversation (#6241).
      it.each<[string, () => AgentView]>([
        ['none yet', () => row({ sessionId: '', transcriptPath: null })],
        ['the one before', () => row({ sessionId: OTHER_SESSION, transcriptPath: join(dirname(path), `${OTHER_SESSION}.jsonl`) })],
        ['its file before', () => row({ transcriptPath: join(dirname(path), `${OTHER_SESSION}.jsonl`) })],
        ['a shell', () => row({ engine: 'terminal', sessionId: '', transcriptPath: null })],
      ])('one that stopped in a conversation the service has not been told of, but %s, is answered with its limit', async (_, was) => {
        begin({ live: async () => [agent] })
        writeFileSync(join(dirname(path), `${OTHER_SESSION}.jsonl`), '')
        writeFileSync(path, refused(at))
        service.tell({ kind: 'running', session: was() })
        const answer = await ask()
        expect(answer).toMatchObject({ agents: [{ id: 'one', account: 'Account 1', limit: { ...LIMIT, next: 'Account 2' } }] })
        expect(answer).not.toHaveProperty('unread')
      })

      it.each<[string, () => Promise<AgentView[]>]>([
        ['does not say', async () => { throw Object.assign(new Error('x'), { code: 'EMADEUP' }) }],
        ['does not answer about', () => new Promise(() => {})],
      ])('one whose conversation the core %s is not answered as one at no limit', async (_, live) => {
        begin({ live })
        service.tell({ kind: 'running', session: row({ sessionId: '', transcriptPath: null }) })
        expect(await ask()).toMatchObject({ agents: [{ id: 'one', account: 'Account 1' }], unread: true })
        // What it was told of before is read all the same.
        writeFileSync(path, '')
        service.tell({ kind: 'running', session: agent })
        await ask()
        appendFileSync(path, refused(at))
        expect(await ask()).toMatchObject({ agents: [{ id: 'one', limit: LIMIT }] })
      })

      it('one the service has not been told of at all, as it has just started, is answered with its limit', async () => {
        begin({ live: async () => [agent] })
        writeFileSync(path, refused(at))
        expect(await ask()).toMatchObject({ agents: [{ id: 'one', limit: LIMIT }] })
      })

      describe('whose conversation the core said just before the service was told more of it', () => {
        /** Asked for by its id, with [was] the core's answer; [told] comes with it, and is handled before it. */
        const askedWhile = async (was: AgentView, told: AgentLife): Promise<void> => {
          let say: ((rows: AgentView[]) => void) | undefined
          begin({ live: () => say ? Promise.resolve([]) : new Promise((resolve) => { say = resolve }) })
          service.tell({ kind: 'running', session: was })
          const asked = ask()
          await soon(() => { expect(say).toBeDefined() })
          say!([{ ...was, model: 'as the core had it' }])
          service.tell(told)
          await asked
        }

        it('is in the newer one: its stop there has its choice', async () => {
          const old = row({ sessionId: OTHER_SESSION, transcriptPath: join(dirname(path), `${OTHER_SESSION}.jsonl`) })
          writeFileSync(old.transcriptPath!, '')
          writeFileSync(path, '')
          await askedWhile(old, { kind: 'running', session: agent })
          appendFileSync(path, refused(Date.now()))
          await soon(() => { expect(last()).toMatchObject({ show: 'choice' }) })
        })

        it('has ended: it is not there again', async () => {
          writeFileSync(path, '')
          await askedWhile(agent, { kind: 'ended', agentId: 'one' })
          expect((await ask()).agents).toEqual([])
        })
      })

      it('its choice is on the row of the run it was offered in, also where the core said its conversation first', async () => {
        const put = vi.fn()
        service = started({ now: Date.now, live: async () => [agent], door: door({ look: async () => IDLE, settled: async () => IDLE }) }, '', put)
        writeFileSync(path, refused(Date.now()))
        service.tell({ kind: 'running', session: { ...row({ sessionId: '', transcriptPath: null }), frameEpoch: 'core:7' } })
        await ask()
        expect(put.mock.calls.map(([session]) => (session as AgentView).frameEpoch)).toEqual(put.mock.calls.map(() => 'core:7'))
      })

      it('one the core says as the service was told it is not told of again', async () => {
        const put = vi.fn(), live = vi.fn(async () => [agent])
        service = started({ now: Date.now, live, door: door({ look: async () => IDLE, settled: async () => IDLE }) }, '', put)
        writeFileSync(path, refused(Date.now()))
        service.tell({ kind: 'running', session: agent })
        await soon(() => { expect(last()).toMatchObject({ show: 'choice' }) })
        const told = put.mock.calls.length
        const answer = await ask()
        expect(answer).toMatchObject({ agents: [{ id: 'one', limit: LIMIT }] })
        expect(answer).not.toHaveProperty('unread')
        expect(live).toHaveBeenCalledOnce()
        expect(put.mock.calls).toHaveLength(told)
      })

      it('its switch says who asked for it while it is under way', async () => {
        begin()
        writeFileSync(path, '')
        service.tell({ kind: 'running', session: agent })
        doing = { ...IDLE, state: 'working' }
        await service.ask('accounts_switch', { agentId: 'one', label: 'Account 2', by: 'agent' })
        // It stands in the queue until it is seen at work.
        await soon(async () => { expect((await ask()).agents).toEqual([{ id: 'one', account: 'Account 1', switching: { to: 'Account 2', by: 'agent', waits: 'turn' } }]) })
        await pick({ action: 'cancel' })
        expect(await ask({ after: 900 })).toEqual({ labels: true, cursor: 0, agents: [{ id: 'one', account: 'Account 1' }], events: [] })
      })

      it('one that ended, and another engine\'s', async () => {
        begin()
        service.tell({ kind: 'running', session: agent })
        service.tell({ kind: 'running', session: row({ agentId: 'shell', engine: 'terminal', transcriptPath: null }) })
        service.tell({ kind: 'ended', agentId: 'one' })
        expect((await ask({ agents: 'all' })).agents).toEqual([{ id: 'shell', account: null }])
      })

      it.each<[string, Asker]>([
        ['a guest', { local: false, owner: false, guest: 'kim@example.invalid' }],
        ['another account on a verified machine share', { local: false, owner: true }],
      ])('from %s is refused', async (_, asker) => {
        begin()
        stop(service)
        for (const payload of [{}, { agents: 'all' }, { after: 0 }]) expect(await ask(payload, asker)).toEqual({ error: 'OWNER_REQUIRED' })
      })

      it('one whose connection closes is held no longer', async () => {
        begin()
        writeFileSync(path, '')
        service.tell({ kind: 'running', session: agent })
        const gone = new AbortController(), asked = ask({ after: 0 }, HERE, gone.signal)
        await settled()
        gone.abort()
        expect(await asked).toMatchObject({ cursor: 0, events: [] })
      })

      it('holds no email, organization, plan, id, key or folder in an answer or a line', async () => {
        for (const name of ['work', 'spare']) people[name] = signedIn(name === 'work' ? X : Y, { email: `planted.${name}@example.invalid`, organization: 'planted Org', plan: 'planted' })
        begin()
        await service.ask('accounts_update', { engine: 'claude', action: 'rename', id: idOf('spare'), name: 'planted@example.invalid' })
        stop(service)
        const answers = [await ask({ after: 0 }), await ask(), await ask({ agents: 'all' }), await ask({ agents: ['planted'] }), await ask({ agents: 'planted' })]
        await soon(() => expect(last()).toEqual(offered()))
        instead = [async () => { throw Object.assign(new Error('planted'), { code: 'RESTART_UNCONFIRMED' }) }]
        await tap(last().stop)
        answers.push(await ask({ after: 1 }), await ask())
        expect(answers.map(({ error, cursor }) => error ?? cursor)).toEqual([1, 1, 1, 1, 'INVALID_REQUEST', 2, 2])
        expect(answers[6].agents[0]).toMatchObject({ limit: { next: 'Account 2' }, lastSwitch: { kind: 'not_switched', to: 'Account 2' } })
        const text = JSON.stringify(answers) + logged.join('\n')
        expect(text).not.toMatch(/planted|@|example|accounts-service-/i)
        for (const secret of [X, Y, idOf('work'), idOf('spare')]) expect(text).not.toContain(secret)
      })
    })

    describe('to an account by its label, as a tool asks for it', () => {
      const WORKING: Look = { ...IDLE, state: 'working' }, both = { account: 'Work', from: 'Personal' }
      /** The service's clock, beside the computer's. */
      let ahead: number
      beforeEach(() => { ahead = 0; writeFileSync(path, '') })
      const ask = (payload: Json = {}, asker?: Asker, closed?: AbortSignal): Promise<Json> =>
        service.ask('accounts_switch', { agentId: 'one', label: 'Work', by: 'agent', ...payload }, asker, closed)
      /** The agent runs on `Personal`, beside `Work`. */
      const named = async (over: Partial<AccountsDeps> = {}): Promise<void> => {
        begin({ now: () => Date.now() + ahead, ...over })
        for (const [name, label] of [['work', 'Personal'], ['spare', 'Work']]) {
          await service.ask('accounts_update', { engine: 'claude', action: 'rename', id: idOf(name), name: label })
        }
        service.tell({ kind: 'running', session: agent })
      }
      /** What it waited for or did is over: its row says nothing more, or why it was not switched. */
      const isOver = () => soon(() => expect(['waiting', 'moving']).not.toContain(last()?.show))

      it('an idle one with room moves as by a tap, with the same steps in the same order, and by an agent', async () => {
        const steps: string[][] = []
        for (const how of ['tap', 'agent']) {
          const did: string[] = []
          agent = row()
          const its = Object.entries(door({
            look: async () => IDLE, settled: async () => IDLE,
            restart: async ({ home: to, sessionId }) => { moves(to); return { ran: 'new', sessionId } },
          })).map(([name, call]) => [name, (...args: never[]) => { did.push(name); return (call as (...args: never[]) => unknown)(...args) }])
          await named({ door: Object.fromEntries(its) as AccountsDeps['door'] })
          did.length = 0
          if (how === 'tap') {
            expect(await pick({ to: idOf('spare') })).toEqual({ state: 'moving' })
            await isOver()
          } else expect(await ask()).toEqual({ state: 'done', ...both })
          expect(last()).toBeUndefined()
          // Whether it is at work is looked at once more.
          steps.push(how === 'tap' ? did : did.filter((_, i) => did.indexOf('look') + 2 !== i))
        }
        expect(steps[1]).toEqual(steps[0])
        expect(said).toEqual([])
        await soon(() => expect(logged).toContain('[accounts] claude switch · agent · done'))
        expect(await ask()).toEqual({ state: 'already', account: 'Work' })
      })

      it.each([' work ', 'WORK'])('%j finds it, and System default its own', async (label) => {
        folder('.claude')
        people['claude default'] = signedIn(W)
        await named()
        doing = WORKING
        expect(await ask({ label })).toEqual({ state: 'waiting', ...both })
        expect(await pick({ action: 'cancel' })).toEqual({ ok: true })
        expect(await ask({ label: 'system default' })).toEqual({ state: 'waiting', account: 'System default', from: 'Personal' })
      })

      it('one at its limit is told once to go on', async () => {
        writeFileSync(path, refused(at))
        await named()
        expect(await ask()).toEqual({ state: 'done', ...both })
        expect(said).toEqual([said1])
      })

      it.each<[string, () => string, string[]]>([
        ['ends', () => '', []], ['ends on its limit', () => refused(Date.now()), [said1]],
      ])('one at work waits, with nothing copied, and moves once its turn %s', async (_, lines, told) => {
        doing = WORKING
        await named()
        expect(await ask()).toEqual({ state: 'waiting', ...both })
        await soon(() => expect([last()?.show, turns.agentIds]).toEqual(['waiting', ['one']]))
        expect(restarts).toEqual([])
        appendFileSync(path, lines())
        doing = IDLE
        turns.end('one')
        await isOver()
        expect([last(), restarts.length, said]).toEqual([undefined, 1, told])
      })

      it('one whose turn ends on its limit after the person paused the one it asked for: refused, and its row offers the next (#5904)', async () => {
        await link('third')
        people.third = signedIn(W); usage.third = { key: W, windows: [room(10)] }
        doing = WORKING
        await named()
        expect(await ask()).toEqual({ state: 'waiting', ...both })
        await soon(() => expect(last()?.show).toBe('waiting'))
        await service.ask('accounts_update', { engine: 'claude', action: 'pause', id: idOf('spare'), paused: true })
        appendFileSync(path, refused(Date.now()))
        doing = IDLE
        turns.end('one')
        await soon(() => expect(last()).toMatchObject({ show: 'choice', from: idOf('work'), to: idOf('third') }))
        expect(restarts).toEqual([])
      })

      it('one that asks for itself waits, and is told to go on once it moved', async () => {
        doing = WORKING
        await named()
        expect(await ask({ self: true })).toEqual({ state: 'waiting', ...both })
        expect(await ask({ self: true })).toEqual({ state: 'waiting', ...both })
        await soon(() => expect([last()?.show, turns.agentIds]).toEqual(['waiting', ['one']]))
        doing = IDLE
        turns.end('one')
        await isOver()
        expect([last(), restarts.length, said]).toEqual([undefined, 1, [said1]])
      })

      it('one that asks for itself is told that it stays, once, when the account is at its limit by then', async () => {
        doing = WORKING
        let spent = false
        await named({ door: door({
          look: async () => doing, settled: async () => doing, say: async (_id, text) => { said.push(text); return 'taken' },
          usage: async (_engine, id) => id === idOf('spare') && spent ? { key: Y, windows: [room(100)] } : null,
        }) })
        expect(await ask({ self: true })).toEqual({ state: 'waiting', ...both })
        await soon(() => expect([last()?.show, turns.agentIds]).toEqual(['waiting', ['one']]))
        spent = true
        doing = IDLE
        turns.end('one')
        await isOver()
        expect(last()).toMatchObject({ show: 'refused', why: 'no_room', resetsAt: resets() })
        expect([said, restarts]).toEqual([['Still on Personal: Work is at its limit. Go on.'], []])
      })

      const asks = async (its: () => Look): Promise<void> => named({ door: door({ look: async () => its() }) })
      it.each<[string, Json, () => Promise<void>, Json]>([
        ['no such label', { label: 'Nobody' }, named, { error: 'UNKNOWN_ACCOUNT' }],
        ['its number, where it has a name', { label: 'Account 2' }, named, { error: 'UNKNOWN_ACCOUNT' }],
        ['an empty one', { label: '  ' }, named, { error: 'UNKNOWN_ACCOUNT' }],
        ['one over 64 characters', { label: 'planted'.repeat(10) }, named, { error: 'UNKNOWN_ACCOUNT' }],
        ['a control character', { label: 'Work\u001b' }, named, { error: 'UNKNOWN_ACCOUNT' }],
        ['a new line behind it', { label: 'Work\n' }, named, { error: 'UNKNOWN_ACCOUNT' }],
        ['an email', { label: 'planted@example.invalid' }, named, { error: 'UNKNOWN_ACCOUNT' }],
        ['two with that label', {}, async () => { await named(); await service.ask('accounts_update', { engine: 'claude', action: 'rename', id: idOf('work'), name: 'WORK' }) }, { error: 'SAME_LABEL' }],
        ['signed out', {}, async () => { people.spare = { state: 'out' }; await named() }, { error: 'SIGNED_OUT', ...both }],
        ['its folder is gone', {}, async () => { people.spare = { state: 'missing' }; await named() }, { error: 'SIGNED_OUT', ...both }],
        ['on an API key', {}, async () => { people.spare = { state: 'apiKey' }; await named() }, { error: 'SIGNED_OUT', ...both }],
        ['nobody can say who is signed in', {}, async () => { people.spare = { state: 'unknown' }; await named() }, { error: 'NOT_READY', ...both }],
        ['at its limit', {}, () => named({ door: door({ usage: async () => ({ key: Y, windows: [room(100)] }) }) }), { error: 'NO_ROOM', ...both, resetsAt: expect.any(Number) }],
        ['unsent text', {}, () => asks(() => ({ ...IDLE, state: 'draft' })), { error: 'DRAFT', ...both }],
        ['background commands', {}, () => asks(() => ({ ...IDLE, commands: 2 })), { error: 'COMMANDS', ...both, commands: 2 }],
        ['an agent that can\'t be read', {}, () => asks(() => ({ ...IDLE, state: 'unreadable' })), { error: 'NOT_READY', ...both }],
        ['its conversation in two panes', {}, () => named({ rows: async () => [agent, row({ agentId: 'two' })] }), { error: 'TWO_PANES', ...both }],
        ['another engine\'s', {}, async () => { agent = row({ engine: 'hermes' }); await named() }, { error: 'NO_ACCOUNTS' }],
        ['one on a local model', {}, async () => { agent = row({ grid: { model: 'qwen' } as never }); await named() }, { error: 'NO_ACCOUNTS' }],
        ['one on another provider', {}, async () => { agent = row({ gateway: 'ori' as never }); await named() }, { error: 'NO_ACCOUNTS' }],
        ['one on an API key itself', {}, async () => { people.work = { state: 'apiKey' }; await named() }, { error: 'NO_ACCOUNTS' }],
        ['a guest\'s harness here', {}, async () => { agent = row({ guest: 'planted@example.invalid' }); await named() }, { error: 'NOT_YOURS' }],
        ['an agent that is not there', { agentId: 'planted' }, named, { error: 'NOT_FOUND' }],
        ['one that doesn\'t run', {}, async () => { agent = row({ active: false }); await named() }, { error: 'NOT_FOUND' }],
        ['a core that can\'t', {}, () => named({ door: door({ moves: async () => false }) }), { error: 'UNSUPPORTED', ...both }],
      ])('is refused, with nothing queued, counted or said: %s', async (_, payload, given, answer) => {
        await given()
        logged = []
        expect(await ask(payload)).toEqual(answer)
        // No engine runs here, so none is seen to have it.
        const lines = logged.filter((line) => line !== '[accounts] claude · not seen who has the conversation open')
        expect([restarts, said, last(), lines.join('\n')]).toEqual([[], [], undefined, ''])
      })

      it.each<Json>([
        { agentId: undefined }, { agentId: '' }, { agentId: 7 }, { label: null }, { label: 7 }, { by: undefined }, { by: 'auto' }, { by: 'tap', self: true },
        { self: 'yes' }, { to: 'planted' }, { stop: 's' }, { action: 'cancel' }, { mayEnd: true }, { now: 'yes' },
      ])('%j is no request', async (payload) => {
        await named()
        expect(await ask(payload)).toEqual({ error: 'INVALID_REQUEST' })
        expect(last()).toBeUndefined()
      })

      it('now, at work: its turn is stopped, and what it stopped is said, to the agent too; never by an agent for itself', async () => {
        await named({
          background: async () => ({ count: 1, lines: ['a'], left: async () => [true] }),
          door: door({
            look: async () => doing, settled: async () => doing, rested: async () => doing,
            say: async (_id, text) => { said.push(text); return 'taken' },
            interrupt: async () => { doing = IDLE; return 'taken' },
            restart: async ({ home: to, sessionId }) => { moves(to); return { ran: 'new', sessionId } },
          }),
        })
        doing = WORKING
        expect(await ask({ now: true, self: true })).toEqual({ error: 'NOW_ON_SELF' })
        expect(last()).toBeUndefined()
        expect(await ask({ now: true, by: 'tap' })).toEqual({ state: 'done', ...both, stoppedTurn: true, commands: 1, survivors: 1 })
        await soon(() => expect(said).toEqual([`${said1} ${stoppedLine('`a` (still running)')}`]))
        // Its command only ever goes to that agent: the log has its count.
        expect(logged).toContain('[accounts] claude switch · survivors · 1')
        expect(logged.join('\n')).not.toContain('`a`')
      })

      it('now, where its commands can\'t be counted (Windows): its turn is stopped, and the agent is told they may have stopped', async () => {
        await named({
          background: async () => null,
          door: door({
            look: async () => doing, settled: async () => doing, rested: async () => doing,
            say: async (_id, text) => { said.push(text); return 'taken' },
            interrupt: async () => { doing = IDLE; return 'taken' },
            restart: async ({ home: to, sessionId }) => { moves(to); return { ran: 'new', sessionId } },
          }),
        })
        doing = WORKING
        expect(await ask({ now: true, by: 'tap' })).toEqual({ state: 'done', ...both, stoppedTurn: true })
        await soon(() => expect(said).toEqual([`${said1} Your background commands may have stopped with the switch; start again the ones you still need.`]))
      })

      it('from a guest is refused', async () => {
        await named()
        expect(await ask({}, { local: false, owner: false, guest: 'kim@example.invalid' })).toEqual({ error: 'OWNER_REQUIRED' })
        expect(last()).toBeUndefined()
      })

      it('from another account on a verified machine share is refused', async () => {
        await named()
        expect(await ask({}, { local: false, owner: true })).toEqual({ error: 'OWNER_REQUIRED' })
        expect(last()).toBeUndefined()
      })

      it('back within 10 minutes is too soon for an agent, not for a person, and then for nobody', async () => {
        await named()
        expect(await ask()).toEqual({ state: 'done', ...both })
        ahead = 4 * MINUTE
        expect(await ask({ label: 'Personal' })).toEqual({ error: 'TOO_SOON', account: 'Personal', from: 'Work', minutes: 6, ago: 4 })
        expect(restarts).toHaveLength(1)
        expect(await ask({ label: 'Personal', by: 'tap' })).toEqual({ state: 'done', account: 'Personal', from: 'Work' })
        // A person's is none that counts.
        expect(await ask()).toMatchObject({ error: 'TOO_SOON', minutes: 6 })
        ahead = 11 * MINUTE
        expect(await ask()).toEqual({ state: 'done', ...both })
      })

      it('one that asks for itself each turn is moved once in 10 minutes', async () => {
        doing = WORKING
        await named()
        expect(await ask({ self: true })).toEqual({ state: 'waiting', ...both })
        await soon(() => expect([last()?.show, turns.agentIds]).toEqual(['waiting', ['one']]))
        doing = IDLE
        turns.end('one')
        await isOver()
        doing = WORKING
        expect(await ask({ self: true, label: 'Personal' })).toMatchObject({ error: 'TOO_SOON', minutes: 10, ago: 0 })
        expect([restarts.length, said]).toEqual([1, [said1]])
        ahead = 10 * MINUTE
        expect(await ask({ self: true, label: 'Personal' })).toEqual({ state: 'waiting', account: 'Personal', from: 'Work' })
      })

      it('on from an account at its limit is never too soon, but not to one that cools down', async () => {
        await link('third')
        people.third = signedIn(W)
        writeFileSync(path, refused(at))
        await named()
        service.tell({ kind: 'running', session: agent })
        await soon(() => expect(last()).toMatchObject({ show: 'choice' }))
        expect(await ask()).toEqual({ state: 'done', ...both })
        appendFileSync(agent.transcriptPath!, refused(Date.now() + 1_000))
        expect(await ask({ label: 'Personal' })).toMatchObject({ error: 'NO_ROOM', account: 'Personal' })
        expect(await ask({ label: 'Account 3' })).toEqual({ state: 'done', account: 'Account 3', from: 'Work' })
        expect(said).toEqual([said1, said1])
      })

      it('two agents that switch each other go one after another, and then it is too soon for both', async () => {
        const at2 = join(folder('work/projects/p'), `${SESSION.slice(0, -1)}2.jsonl`)
        writeFileSync(at2, '')
        let two = row({ agentId: 'two', sessionId: `${SESSION.slice(0, -1)}2`, transcriptPath: at2 }), under = 0, most = 0
        await named({ rows: async () => [agent, two], door: door({
          look: async () => IDLE, settled: async () => IDLE, restart: async ({ row: { agentId }, home: to, sessionId }) => {
            most = Math.max(most, ++under)
            await settled()
            const moved = { claudeHome: to, transcriptPath: join(to!, 'projects', 'p', `${sessionId}.jsonl`) }
            if (agentId === 'one') agent = { ...agent, ...moved }
            else two = { ...two, ...moved }
            under--
            return { ran: 'new', sessionId }
          },
        }) })
        service.tell({ kind: 'running', session: two })
        expect(await Promise.all([ask(), ask({ agentId: 'two' })])).toEqual([{ state: 'done', ...both }, { state: 'done', ...both }])
        expect(most).toBe(1)
        for (const agentId of ['one', 'two']) expect(await ask({ agentId, label: 'Personal' })).toMatchObject({ error: 'TOO_SOON' })
      })

      it('the same twice at once is one switch, done for both', async () => {
        await named()
        expect(await Promise.all([ask(), ask()])).toEqual([{ state: 'done', ...both }, { state: 'done', ...both }])
        expect(restarts).toHaveLength(1)
      })

      it('another account while one waits is ALREADY; the person\'s tap or pick takes its place, and is none to replace', async () => {
        await link('third')
        people.third = signedIn(W)
        doing = WORKING
        await named()
        expect(await ask({ self: true })).toEqual({ state: 'waiting', ...both })
        expect(await ask({ self: true, label: 'Account 3' })).toEqual({ error: 'ALREADY', account: 'Account 3', from: 'Personal' })
        expect(await ask({ by: 'tap', label: 'Account 3' })).toEqual({ state: 'waiting', account: 'Account 3', from: 'Personal' })
        expect(await ask()).toEqual({ error: 'ALREADY', ...both })
        expect(await pick({ to: idOf('spare') })).toEqual({ state: 'moving' })
        await soon(() => expect(last()).toMatchObject({ show: 'waiting', to: idOf('spare') }))
        doing = IDLE
        turns.end('one')
        await isOver()
        expect(restarts.map(({ home: to }) => to)).toEqual([join(places(), 'spare')])
      })

      it('one whose asker is gone is answered, and goes on', async () => {
        let go!: () => void
        const open = new Promise<void>((resolve) => { go = resolve }), closed = new AbortController()
        await named()
        instead = [async () => { await open; moves(join(places(), 'spare')); return { ran: 'new', sessionId: SESSION } }]
        const asked = ask({}, HERE, closed.signal)
        await soon(() => expect(restarts).toHaveLength(1))
        closed.abort()
        expect(await asked).toEqual({ state: 'moving', ...both })
        go()
        await isMoved()
      })

      it.each<[string, () => Promise<Awaited<ReturnType<AccountsDeps['door']['restart']>>>, string]>([
        ['it did not start there', async () => ({ ran: 'old', sessionId: SESSION }), 'WENT_BACK'],
        ['no engine came back', async () => { agent = { ...agent, active: false }; return { ran: 'none' } }, 'STOPPED'],
        // Its row names a folder of neither account. One whose engine is still on its way is waited for (accounts/switcher.ts
        // LANDS_MS, #5985).
        ['nobody knows where it is', async () => {
          agent = row({ claudeHome: join(places(), 'neither') })
          throw Object.assign(new Error('x'), { code: 'RESTART_UNCONFIRMED' })
        }, 'UNSURE'],
        ['its lab refuses the conversation there', async () => {
          moves(join(places(), 'spare'))
          doing = { state: 'asks', dialog: 'account', commands: 0 }
          return { ran: 'new', sessionId: SESSION }
        }, 'LAB_REFUSED'],
      ])('says why it ended: %s', async (_, ends, error) => {
        await named()
        instead = [ends]
        expect(await ask()).toEqual({ error, ...both })
      })

      it('holds no email, organization, plan, id, key, folder or typed text in an answer or a line', async () => {
        for (const name of ['work', 'spare']) people[name] = signedIn(name === 'work' ? X : Y, { email: `planted.${name}@example.invalid`, organization: 'planted Org', plan: 'planted' })
        await link('third')
        people.third = { state: 'out' }
        await named()
        await list(service)
        await service.ask('accounts_update', { engine: 'claude', action: 'rename', id: idOf('third'), name: 'planted@example.invalid' })
        const answers = [await ask({ label: 'planted text' }), await ask({ agentId: 'planted' }), await ask({ label: 'planted@example.invalid' }), await ask({ label: 'Account 3' })]
        instead = [async () => { throw Object.assign(new Error('planted'), { code: 'RESTART_UNCONFIRMED' }) }]
        answers.push(await ask(), await ask({ label: 'Personal' }), await ask())
        expect(answers.map(({ error, state }) => error ?? state)).toEqual(['UNKNOWN_ACCOUNT', 'NOT_FOUND', 'UNKNOWN_ACCOUNT', 'SIGNED_OUT', 'WENT_BACK', 'already', 'TOO_SOON'])
        const text = JSON.stringify(answers) + logged.join('\n')
        expect(text).not.toMatch(/planted|@|example|accounts-service-/i)
        for (const secret of [X, Y, ...['work', 'spare', 'third'].map((name) => idOf(name))]) expect(text).not.toContain(secret)
      })
    })

    describe('by the automatic setting', () => {
      beforeEach(() => { switchOn = true })
      const autoEnds = () => counted.filter((metric) => metric.startsWith('account_switch_'))
      /** It stops at its limit, and its row has said something since. */
      const stopsThere = async (): Promise<string> => {
        begin()
        stop(service)
        await soon(() => expect(service.published.length).toBeGreaterThan(0))
        return service.published[0][1].accountState.stop
      }

      // Off also where the account can't be asked, or is another's (accounts/setting.spec.ts).
      it('off: the agent at its limit has its choice, and nothing moves', async () => {
        switchOn = false
        await offeredOne()
        await settled()
        expect([last(), restarts, autoEnds()]).toEqual([offered(), [], []])
      })

      it('on: the agent at its limit goes on under the next account with no tap, and is told to go on once', async () => {
        await stopsThere()
        await isMoved()
        expect([restarts.map(({ home: to, commandsMayEnd }) => [to, commandsMayEnd]), said, await choices(service)]).toEqual([[[join(places(), 'spare'), 0]], [said1], []])
        expect(service.published.map(([, fields]) => fields.accountState?.show)).not.toContain('choice')
        await soon(() => expect(autoEnds()).toEqual(['account_switch_claude_auto_done']))
      })

      // It goes past them: the restart ends those it read, and the agent is told which (#5926).
      it('with background commands: it goes, ends them, and the agent is told to go on and start them again', async () => {
        doing = { ...IDLE, commands: 2 }
        begin({ background: async () => ({ count: 2, lines: ['npm run watch', 'make serve'], left: async () => [false, false] }) })
        stop(service)
        await isMoved()
        await soon(() => expect(said).toHaveLength(1))
        expect([restarts.map(({ commandsMayEnd }) => commandsMayEnd), said]).toEqual([[2], [`${said1} ${stoppedLine('`npm run watch`, `make serve`')}`]])
        await soon(() => expect(autoEnds()).toEqual(['account_switch_claude_auto_done']))
        expect(logged.join('\n')).not.toContain('npm run watch')
      })

      // The core reads an agent idle once its turn failed, though its subagents run (core/turns/turnHooks.ts, R5), so only the
      // failure's kind says whether it is moved. Looked at one after another: the one at no limit has been, as the other moves.
      it('with a subagent at work: it goes at a usage limit, and after no other failure', async () => {
        const failed = (sessionId: string, change: Json = {}): string => refused(at).split('\n').filter(Boolean).flatMap((each) => {
          const line = JSON.parse(each)
          if (line.isApiErrorMessage !== true) return [each]
          const by = (type: string, content: Json, more: Json = {}) => JSON.stringify({ type, sessionId, timestamp: line.timestamp, message: { role: type, content: [content] }, ...more })
          return [
            by('assistant', { type: 'tool_use', id: 'toolu_1', name: 'Agent', input: {} }),
            by('user', { type: 'tool_result', tool_use_id: 'toolu_1', content: 'ok' }, { toolUseResult: { isAsync: true, status: 'async_launched', agentId: 'a1' } }),
            JSON.stringify({ ...line, ...change }),
          ]
        }).map((each) => `${each}\n`).join('')
        const other = row({ agentId: 'other', sessionId: OTHER_SESSION, claudeHome: join(places(), 'spare'), transcriptPath: join(folder('spare/projects/p'), `${OTHER_SESSION}.jsonl`) })
        begin({ rows: async () => [other, agent] })
        at = Date.now()
        writeFileSync(other.transcriptPath!, failed(OTHER_SESSION, { error: 'server_error', apiError: undefined, apiErrorParams: undefined, apiErrorStatus: 529,
          message: { role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: 'API Error: 529 Overloaded' }], stop_reason: 'stop_sequence' } }))
        service.tell({ kind: 'running', session: other })
        writeFileSync(path, failed(SESSION))
        service.tell({ kind: 'running', session: agent })
        await isMoved()
        expect(restarts.map(({ row: { agentId }, home: to }) => [agentId, to])).toEqual([['one', join(places(), 'spare')]])
      })

      it('with unsent text: the switch\'s own row says so, and nothing is ended or thrown away', async () => {
        doing = { ...IDLE, state: 'draft' }
        const id = await stopsThere()
        await soon(() => expect(last()).toMatchObject({ show: 'refused', stop: id, from: idOf('work'), why: 'draft' }))
        expect(restarts).toEqual([])
        // Once is enough: the person chooses from here.
        await service.ask('accounts_list')
        await settled()
        expect(autoEnds()).toEqual(['account_switch_claude_auto_refused', 'account_switch_refused_draft'])
      })

      it('its next account at its limit too is a new stop, and the chain ends there: none is picked again', async () => {
        await stopsThere()
        await isMoved()
        usage.spare = { key: Y, windows: [room(100)] }
        const later = Date.now() + 1_000
        appendFileSync(agent.transcriptPath!, refused(later).split('\n').filter((line) => !line.includes('"type":"user"')).join('\n'))
        service.tell({ kind: 'running', session: agent })
        await soon(() => expect(last()).toMatchObject({ show: 'none', from: idOf('spare') }))
        await settled()
        expect([restarts.length, said]).toEqual([1, [said1]])
      })

      describe('the other agents on that account', () => {
        /** Agents on `work` that stand at no limit, each in its conversation; and what the daemon is asked to follow. */
        let team: AgentView[], looks: Record<string, Look>, hold: Promise<void> | null, escaped: number, cut: string[]
        let lines: { agentIds: readonly string[]; tell(agentId: string, type: string): void }[]
        const member = (n: number): AgentView => {
          const sessionId = `00000000-0000-4000-8000-00000000010${n}`, transcriptPath = join(folder('work/projects/p'), `${sessionId}.jsonl`)
          writeFileSync(transcriptPath, `${JSON.stringify({ type: 'user', sessionId, timestamp: new Date(Date.now() - MINUTE).toISOString(), message: { role: 'user', content: 'go' } })}\n`)
          return row({ agentId: `member-${n}`, sessionId, transcriptPath })
        }
        beforeEach(() => { team = [member(1), member(2)]; looks = {}; hold = null; lines = []; escaped = 0; cut = [] })
        const crew = async (over: Partial<AccountsDeps> = {}): Promise<Service> => {
          service = up({
            rows: async () => team,
            local: async () => ({ machineId: 'here', request: vi.fn(), close: () => {}, watch: async (agentIds, heard) => {
              lines.push({ agentIds, tell: (agentId, type) => { heard(agentId, { type, payload: {} }) } })
              return true
            } }),
            door: door({
              look: async ({ agentId }) => looks[agentId] ?? IDLE, settled: async ({ agentId }) => looks[agentId] ?? IDLE,
              // Esc ends a working one's turn.
              interrupt: async ({ agentId }) => { escaped++; delete looks[agentId]; return 'taken' },
              rested: async ({ agentId }, signal) => looks[agentId] ? CORE.rested({ agentId } as AgentView, signal) : IDLE,
              say: async (_id, text) => { said.push(text); return 'taken' },
              restartHere: async ({ agentId, sessionId }) => {
                cut.push(agentId)
                delete looks[agentId]
                const at = team.findIndex((each) => each.agentId === agentId)
                team[at] = { ...team[at], processIdentity: { pid: 4243 + at, executable: 'claude', startMarker: 'another' } }
                return { ran: 'new', sessionId }
              },
              restart: async (ask) => {
                restarts.push(ask)
                await hold
                delete looks[ask.row.agentId]
                const at = team.findIndex(({ agentId }) => agentId === ask.row.agentId)
                service.tell({ kind: 'ended', agentId: ask.row.agentId })
                team[at] = { ...team[at], claudeHome: ask.home, transcriptPath: join(ask.home!, 'projects', 'p', `${ask.sessionId}.jsonl`) }
                service.tell({ kind: 'running', session: team[at] })
                return { ran: 'new', sessionId: ask.sessionId }
              },
            }),
            ...over,
          })
          for (const each of team) service.tell({ kind: 'running', session: each })
          // Who is signed in where is known, as it is once the person or a stop has read it.
          await list(service)
          return service
        }
        const limitOf = (key: string, at = Date.now()) => ({ engine: 'claude', key, window: 'five_hour', until: at + HOUR, hitAt: at - MINUTE })
        /** It moved, and its row says nothing of that once it went through (#5852): it showed it moving, and shows no row since. */
        const moved = (...ns: number[]) => soon(() => {
          for (const n of ns) {
            const shown = service.published.filter(([agentId]) => agentId === `member-${n}`).map(([, fields]) => fields.accountState?.show)
            expect([shown.includes('moving'), shown.at(-1)]).toEqual([true, undefined])
          }
        })
        const left = async (): Promise<number> => (await list(service)).left

        it('a limit another computer tells of moves them one after another, silently, and the list says how many are left', async () => {
          let go!: () => void
          hold = new Promise((resolve) => { go = resolve })
          await crew()
          await service.ask('accounts_sync', { at: Date.now(), cooldowns: [limitOf(X)] }, AWAY)
          await soon(() => expect(restarts).toHaveLength(1))
          await settled()
          expect([restarts.length, await left()]).toEqual([1, 2])
          // The count alone, for a window that shows it as agents move: no engine is asked anything for it.
          expect(await service.ask('accounts_list', { left: true })).toEqual({ engines: [{ engine: 'claude', left: 2 }, { engine: 'codex', left: 0 }] })
          go()
          await moved(1, 2)
          expect([restarts.map(({ row: { agentId }, home: to }) => [agentId, to]), said, await left()])
            .toEqual([[['member-1', join(places(), 'spare')], ['member-2', join(places(), 'spare')]], [], 0])
          await soon(() => expect(autoEnds()).toEqual(['account_switch_claude_auto_done', 'account_switch_claude_auto_done']))
        })

        it('a busy one moves once its turn ends', async () => {
          looks = { 'member-1': { ...IDLE, state: 'working' } }
          await crew()
          await service.ask('accounts_sync', { at: Date.now(), cooldowns: [limitOf(X)] }, AWAY)
          await moved(2)
          await settled()
          expect([restarts.map(({ row: { agentId } }) => agentId), await left()]).toEqual([['member-2'], 1])
          looks = {}
          lines.findLast(({ agentIds }) => agentIds.includes('member-1'))!.tell('member-1', 'turn_ended')
          await moved(1)
          expect(said).toEqual([])
        })

        it('a computer that slept through the limit hears of it as an agent there is next used, and then moves them', async () => {
          let clock = Date.now()
          await crew({ now: () => clock })
          other.answer = async () => ({ at: clock, cooldowns: [limitOf(X, clock)], shared: [], accounts: [] })
          service.tell({ kind: 'running', session: team[0] })
          await settled()
          expect(restarts).toEqual([])
          clock += 11 * MINUTE
          service.tell({ kind: 'running', session: team[0] })
          await moved(1, 2)
          expect(said).toEqual([])
        })

        it('none moves for a limit of another account, nor with the setting off', async () => {
          await crew()
          await service.ask('accounts_sync', { at: Date.now(), cooldowns: [limitOf(Y)] }, AWAY)
          switchOn = false
          await service.ask('accounts_sync', { at: Date.now(), cooldowns: [limitOf(X)] }, AWAY)
          await settled()
          expect([restarts, await left()]).toEqual([[], 0])
        })

        it('turned off midway, here or on another computer: the one that restarts ends there, and the rest stay', async () => {
          let go!: () => void
          hold = new Promise((resolve) => { go = resolve })
          await crew()
          await service.ask('accounts_sync', { at: Date.now(), cooldowns: [limitOf(X)] }, AWAY)
          await soon(() => expect(restarts).toHaveLength(1))
          // Nothing tells this computer: the account is asked before the next move.
          switchOn = false
          go()
          await moved(1)
          await settled()
          expect([restarts.length, await left()]).toEqual([1, 0])
        })

        it('agents that can\'t be read as a limit comes are logged by their kind, and none moves', async () => {
          let broken = false
          await crew({ rows: async () => {
            if (broken) throw Object.assign(new Error('ada@example.invalid in /Users/ada'), { code: 'AGENTS_UNREAD' })
            return team
          } })
          broken = true
          logged = []
          await service.ask('accounts_sync', { at: Date.now(), cooldowns: [limitOf(X)] }, AWAY)
          await soon(() => expect(logged).toContain('[accounts] automatic · agents not read · AGENTS_UNREAD'))
          await settled()
          expect(restarts).toEqual([])
          expect(logged.join('\n')).not.toContain('ada')
        })

        it('busy ones whose turns can\'t be followed wait, and that is logged by its kind', async () => {
          looks = { 'member-1': { ...IDLE, state: 'working' }, 'member-2': { ...IDLE, state: 'working' } }
          await crew({ local: async () => { throw Object.assign(new Error('ada@example.invalid'), { code: 'DAEMON_GONE' }) } })
          await service.ask('accounts_sync', { at: Date.now(), cooldowns: [limitOf(X)] }, AWAY)
          await soon(() => expect(logged).toContain('[accounts] turns not followed · DAEMON_GONE'))
          expect([restarts, await left()]).toEqual([[], 2])
          expect(logged.join('\n')).not.toContain('ada')
        })

        // Use an account for the running agents too (#5820): the person's Move all, whatever the automatic setting says.
        describe('Move all', () => {
          beforeEach(() => { switchOn = false })
          const use = (over: Json = {}): Promise<Json> =>
            service.ask('accounts_update', { engine: 'claude', action: 'move', id: idOf('spare'), moveId: 'move-1', ...over })
          const moving = async (): Promise<Json> => (await list(service)).moving

          it('each account row names the person\'s agents here that could move from it, by id alone', async () => {
            await crew()
            expect(rows(await list(service), 'id', 'agents')).toEqual(expect.arrayContaining([[idOf('work'), ['member-1', 'member-2']], [idOf('spare'), []]]))
          })

          // Each engine's Move all takes its own agents alone, to its own account (#5900): agentsOf reads that engine's accounts only.
          it('a Codex agent is on no Claude Code row and moves with no Claude Code Move all, nor Claude Code agents with Codex\'s', async () => {
            team = [...team, row({ agentId: 'codex-1', engine: 'codex', sessionId: '01a20001-1111-7222-8333-444455556677', claudeHome: null, codexHome: null })]
            await crew()
            expect(rows(await list(service), 'id', 'agents')).toEqual(expect.arrayContaining([[idOf('work'), ['member-1', 'member-2']], [idOf('spare'), []]]))
            expect(await service.ask('accounts_update', { engine: 'codex', action: 'move', id: idOf('codex default'), moveId: 'move-0' })).not.toHaveProperty('error')
            await settled()
            expect(restarts).toEqual([])
            await use()
            await moved(1, 2)
            expect(restarts.map(({ row: { agentId } }) => agentId)).toEqual(['member-1', 'member-2'])
          })

          it('moves the agents on other accounts to that one, one after another, as a tap each; new agents start where they did', async () => {
            await crew()
            const answer = await use()
            expect(claude(answer).moving).toEqual({ moveId: 'move-1', to: idOf('spare'), left: 2, moved: [], stayed: [] })
            expect(rows(claude(answer), 'id', 'inUse')).toEqual(expect.arrayContaining([[idOf('spare'), false]]))
            await moved(1, 2)
            expect(restarts.map(({ row: { agentId }, home: to }) => [agentId, to]))
              .toEqual([['member-1', join(places(), 'spare')], ['member-2', join(places(), 'spare')]])
            await soon(async () => expect(await moving()).toEqual({ moveId: 'move-1', to: idOf('spare'), left: 0, moved: ['member-1', 'member-2'], stayed: [] }))
            // The count alone carries it too, for the windows that follow it as agents move: no engine is asked.
            expect(await service.ask('accounts_list', { left: true })).toEqual({ engines: [
              { engine: 'claude', left: 0, moving: { moveId: 'move-1', to: idOf('spare'), left: 0, moved: ['member-1', 'member-2'], stayed: [] } },
              { engine: 'codex', left: 0 },
            ] })
            expect(said).toEqual([])
            expect(logged).toContain('[accounts] move all · claude · ended · 2 moved · 0 stayed')
          })

          it('one its disk won\'t keep still goes, and the log says so', async () => {
            await crew()
            const state = join(root, 'data', 'accounts-state.json')
            rmSync(state, { force: true })
            mkdirSync(join(state, 'in-the-way'), { recursive: true })
            expect(claude(await use()).moving).toMatchObject({ moveId: 'move-1', left: 2 })
            await soon(() => expect(logged.filter((line) => line.startsWith('[accounts] move all not kept · '))).not.toEqual([]))
          })

          it('asked twice, each moves once; Use moves none', async () => {
            await crew()
            await service.ask('accounts_update', { engine: 'claude', action: 'use', id: idOf('spare') })
            await settled()
            expect([restarts, await moving()]).toEqual([[], undefined])
            await Promise.all([use(), use()])
            await moved(1, 2)
            expect(restarts).toHaveLength(2)
          })

          it('one that stays says why, and Stop leaves what has not begun', async () => {
            let go!: () => void
            hold = new Promise((resolve) => { go = resolve })
            team = [member(1), member(2), member(3)]
            looks = { 'member-2': { ...IDLE, state: 'draft' } }
            await crew()
            await use()
            await soon(() => expect(restarts).toHaveLength(1))
            // It answers the list, as every change does: what the windows show then.
            expect((await service.ask('accounts_update', { engine: 'claude', action: 'stop' })).engines).toHaveLength(2)
            go()
            await moved(1)
            await settled()
            expect(await moving()).toEqual({ moveId: 'move-1', to: idOf('spare'), left: 0, moved: ['member-1'], stayed: [] })
            await use({ moveId: 'move-2' })
            await soon(async () => expect((await moving()).left).toBe(0))
            expect(await moving()).toMatchObject({ moveId: 'move-2', stayed: [{ agentId: 'member-2', why: 'draft' }] })
          })

          it('Now: a working one\'s turn is stopped, and it moves without waiting for that turn to end', async () => {
            looks = { 'member-1': { ...IDLE, state: 'working' } }
            await crew()
            await use({ now: true })
            // Its row says it moved till its next turn ends, as after any Now (#5869).
            await soon(() => expect(restarts.map(({ row: { agentId } }) => agentId)).toEqual(['member-1', 'member-2']))
            await soon(async () => expect(await moving()).toMatchObject({ left: 0, moved: ['member-1', 'member-2'] }))
          })

          it('Now, at a place that says that all of their work stops: four side by side with no Esc, and one it cannot reach says why', async () => {
            let go!: () => void
            hold = new Promise((resolve) => { go = resolve })
            team = [1, 2, 3, 4, 5, 6].map(member)
            const states: Look['state'][] = ['working', 'asks', 'draft', 'unreadable', 'working', 'working']
            looks = Object.fromEntries(team.map(({ agentId }, i) => [agentId, { ...IDLE, state: states[i]! }]))
            // The sixth's conversation is open in two panes.
            team.push(row({ ...team[5], agentId: 'member-9' }))
            await crew()
            await use({ now: true, stopsWork: true })
            await soon(() => expect(restarts).toHaveLength(4))
            await settled()
            expect(restarts).toHaveLength(4)
            go()
            const five = [1, 2, 3, 4, 5].map((n) => `member-${n}`)
            await soon(async () => expect(await moving()).toMatchObject({ left: 0 }))
            const { moved: went, stayed } = await moving()
            expect([[...went].sort(), stayed]).toEqual([five, expect.arrayContaining(['member-6', 'member-9'].map((agentId) => ({ agentId, why: 'two_panes' })))])
            expect(restarts.map(({ row: { agentId } }) => agentId).sort()).toEqual(five)
            expect([[...cut].sort(), escaped]).toEqual([five, 0])
            for (const over of [{ stopsWork: true }, { now: true, stopsWork: 'yes' }]) expect(await use({ moveId: 'move-2', ...over })).toEqual({ error: 'INVALID_REQUEST' })
          })

          it('a daemon that restarts midway goes on with what was not asked for', async () => {
            let go!: () => void
            hold = new Promise((resolve) => { go = resolve })
            await crew()
            await use()
            await soon(() => expect(restarts).toHaveLength(1))
            const kept = JSON.parse(readFileSync(join(root, 'data', 'accounts-state.json'), 'utf8')).moves
            expect(kept).toEqual([expect.objectContaining({ engine: 'claude', moveId: 'move-1', waiting: ['member-2'], asked: ['member-1'] })])
            hold = null
            go()
            restarts = []
            await crew()
            await moved(2)
            expect(restarts.map(({ row: { agentId } }) => agentId)).toContain('member-2')
          })

          it('a daemon that restarts with four under way starts none of them twice, and names every one', async () => {
            // The first service never hears how its four ended.
            hold = new Promise(() => {})
            team = [1, 2, 3, 4, 5, 6].map(member)
            looks = Object.fromEntries(team.map(({ agentId }) => [agentId, { ...IDLE, state: 'working' as const }]))
            await crew()
            await use({ now: true, stopsWork: true })
            await soon(() => expect(restarts).toHaveLength(4))
            hold = null
            looks = {}
            await crew()
            await soon(async () => expect(await moving()).toMatchObject({ left: 0 }))
            const { moved: went, stayed } = await moving(), six = [1, 2, 3, 4, 5, 6].map((n) => `member-${n}`)
            expect([...went, ...stayed.map(({ agentId }: { agentId: string }) => agentId)].sort()).toEqual(six)
            await soon(() => expect(team.map(({ claudeHome }) => claudeHome)).toEqual(six.map(() => join(places(), 'spare'))))
            // The core answers an id it knows with that one's end: asked again under it, it restarts nothing.
            expect(new Set(restarts.map(({ row: { agentId }, creationId }) => `${agentId} ${creationId}`)).size).toBe(6)
          })

          it('after a restart, one whose engine the core sees again a moment later waits for it, and one it no longer has is let go', async () => {
            const state = join(root, 'data', 'accounts-state.json')
            mkdirSync(join(root, 'data'), { recursive: true })
            writeFileSync(state, JSON.stringify({ moves: [{ engine: 'claude', moveId: 'move-1', to: idOf('spare'), at: Date.now(), now: false, waiting: ['member-1', 'member-9'], asked: null, moved: [], stayed: [] }] }), { mode: 0o600 })
            team = [{ ...member(1), active: false }]
            await crew()
            await soon(async () => expect(await moving()).toMatchObject({ left: 1, moved: [], stayed: [] }))
            expect(restarts).toEqual([])
          })

          it('its account removed meanwhile, those still in line stay where they are', async () => {
            looks = { 'member-1': { ...IDLE, state: 'working' }, 'member-2': { ...IDLE, state: 'working' } }
            await crew()
            await use()
            await settled()
            // Its sign-out is folders.spec's: here its folder is gone, which wants none.
            rmSync(join(places(), 'spare'), { recursive: true })
            expect(await service.ask('accounts_remove', { id: idOf('spare') })).toEqual({ ok: true })
            expect(await moving()).toMatchObject({ left: 0, moved: [], stayed: [] })
            looks = {}
            for (const { tell, agentIds } of lines) for (const agentId of agentIds) tell(agentId, 'turn_ended')
            await settled()
            expect(restarts).toEqual([])
            expect(logged).toContain('[accounts] move all · claude · stopped · 2')
          })

          it('one kept for an account that is no longer there goes no further', async () => {
            const state = join(root, 'data', 'accounts-state.json')
            mkdirSync(join(root, 'data'), { recursive: true })
            writeFileSync(state, JSON.stringify({ moves: [{ engine: 'claude', moveId: 'move-1', to: 'gone', at: Date.now(), now: false, waiting: ['member-1'], asked: null, moved: [], stayed: [] }] }), { mode: 0o600 })
            await crew()
            await settled()
            expect([restarts, await moving()]).toEqual([[], undefined])
          })

          it('an engine, an account or a request not known is refused', async () => {
            await crew()
            expect(await use({ id: 'nobody' })).toEqual({ error: 'NOT_FOUND' })
            for (const over of [{ moveId: 7 }, { moveId: 'm'.repeat(65) }, { now: 'yes' }, { id: 7 }]) {
              expect(await use(over)).toEqual({ error: 'INVALID_REQUEST' })
            }
            expect(restarts).toEqual([])
            expect(await service.ask('accounts_update', { engine: 'grok', action: 'stop' })).toEqual({ error: 'INVALID_REQUEST' })
          })
        })
      })
    })

    // A case's service is never stopped, as it lives as long as the daemon in the product: what it does once its case is
    // over must be none of the next case's (#5855). The first case leaves its switch at the restart for the second to answer.
    describe('whose case ends while it is under way', () => {
      it('is left at its restart', async () => {
        let release!: () => void
        const answered = new Promise<void>((resolve) => { release = resolve })
        const mine = own
        instead = [async () => { await answered; return { ran: 'new', sessionId: SESSION } }]
        expect(await tap(await offeredOne({ rows: async () => { if (mine.over) held!.rowsAfter++; return [agent] } }))).toEqual({ ok: true })
        await soon(() => expect(restarts).toHaveLength(1))
        held = { release, root, case: own, rowsAfter: 0, tell: service.tell }
      })

      it('goes no further there once the next case runs, and reaches none of what is that case\'s', async () => {
        const first = held!
        expect(await tap(await offeredOne())).toEqual({ ok: true })
        await isMoved()
        await soon(() => expect(turns.agentIds).toEqual(['one']))
        const mine = turns, lines = [...logged], told = [...said], asked = restarts.length, late = first.case.late
        first.release()
        // Either it went on, or its restart's answer was held as late.
        await soon(() => expect(turns !== mine || logged.length > lines.length || said.length > told.length || first.case.late > late).toBe(true))
        expect(turns).toBe(mine)
        expect(logged).toEqual(lines)
        expect([said, restarts.length, first.rowsAfter]).toEqual([told, asked, 0])
        expect(existsSync(first.root)).toBe(false)
        expect(first.case.late).toBeGreaterThan(late)
        // The core tells it of the agent there, and it reads its clock, which answered at once in its case: that step ends.
        const thrown = first.case.thrown
        expect(() => { first.tell({ kind: 'running', session: agent }) }).toThrow(CaseOver)
        expect(first.case.thrown).toBe(thrown + 1)
        expect([turns, logged]).toEqual([mine, lines])
        // Its turn there ends on its own switch, and its row still says nothing of it.
        turns.end('one')
        await soon(() => expect(last()).toBeUndefined())
      })
    })
  })

  it('agents that can\'t be read as it starts lose nothing that is kept for them', async () => {
    const file = join(root, 'data', 'accounts-state.json'), kept = JSON.stringify({ v: 1, picks: [{ agentId: 'one', at: 1 }] })
    writeFileSync(file, kept, { mode: 0o600 })
    up({ rows: async () => { throw Object.assign(new Error('x'), { code: 'AGENTS_UNREAD' }) } })
    await soon(() => expect(logged).toContain('[accounts] agents not looked at · AGENTS_UNREAD'))
    expect(readFileSync(file, 'utf8')).toBe(kept)
  })

  it('names System default as that, where its account has no name', async () => {
    people['claude default'] = signedIn(W)
    const service = up()
    stop(service, { claudeHome: null, transcriptPath: path = join(folder('.claude/projects/p'), 'one.jsonl') })
    await soon(async () => expect(await choices(service)).toEqual([expect.objectContaining({ from: 'System default', to: 'Account 2' })]))
  })

  it('names no account to go to when none is known to come back', async () => {
    const service = up()
    await list(service)
    people.spare = { state: 'out' }
    await service.ask('accounts_sync', { at: Date.now(), cooldowns: [{ engine: 'claude', key: Y, window: 'five_hour', until: at + HOUR, hitAt: Date.now() }] }, AWAY)
    stop(service)
    await soon(async () => expect(await choices(service)).toEqual([expect.objectContaining({ from: 'Account 1', to: 'Account 1' })]))
    // Its own folder can't be read any more, so not even that one is known to.
    people.work = { state: 'unknown' }
    await list(service)
    await soon(async () => expect(await choices(service)).toEqual([expect.objectContaining({ from: 'Account 1', to: null })]))
  })

  it('what was kept for agents that are no more goes as it starts', async () => {
    const file = join(root, 'data', 'accounts-state.json')
    const picked = (agentId: string) => ({ agentId, at: 1 })
    writeFileSync(file, JSON.stringify({ v: 1, picks: [picked('gone'), picked('one')] }), { mode: 0o600 })
    const before = readFileSync(file, 'utf8')
    up({ rows: async () => [row()] })
    await soon(() => expect(readFileSync(file, 'utf8')).not.toBe(before))
    expect(readFileSync(file, 'utf8')).not.toContain('gone')
    expect(readFileSync(file, 'utf8')).toContain('one')
  })
})

describe('the list by label, for the tools of the person\'s agents', () => {
  const agent = (agentId: string, over: Partial<AgentView> & { displayName?: string } = {}): AgentView =>
    ({ agentId, engine: 'claude', active: true, transcriptPath: null, model: null, displayName: agentId, ...over }) as AgentView
  /** Once it has started, with nobody asked who is signed in. */
  const isLooked = (service: Service) => service.ask('accounts_list', { newAgents: true })
  const inProcess = (requests: ServiceRequests, payload: Json, asker = HERE) => requests.accounts_list!({ labels: true, ...payload }, asker) as Promise<Json>
  const labelled = async (service: Service, payload: Json = {}): Promise<Json[]> => claude(await service.ask('accounts_list', { labels: true, ...payload })).accounts

  it('has who is signed in where and what is left right after the start, read once for all who ask at once, and what is a minute old is read again', async () => {
    await link('work')
    people = { 'claude default': signedIn(W), work: signedIn(X) }
    usage = { 'claude default': { key: W, windows: [read(10)] }, work: { key: X, windows: [read(40, NOW - MINUTE / 2)] } }
    other.answer = holds([there(X, read(61, NOW, { window: 'seven_day' }))], record(X, 'Work'))
    const asks = vi.fn(async (_engine: string, id: string) => usage[id === idOf('work') ? 'work' : 'claude default'])
    const service = started({ door: { ...CORE, usage: asks, endSignIn: async () => {}, signInStands: async () => 'none' } })
    const [accounts, away] = await Promise.all([labelled(service), service.ask('accounts_list', { labels: true }, AWAY)])
    expect(accounts).toMatchObject([
      { label: 'System default', state: 'ready', fiveHour: { usedPercent: 10 }, newAgents: true },
      { label: 'Work', state: 'ready', fiveHour: { usedPercent: 40 }, week: { usedPercent: 61 }, newAgents: false },
    ])
    expect(away).toMatchObject({ labels: true, engines: [{ engine: 'claude', accounts }, { engine: 'codex', accounts: [{ label: 'System default', state: 'signed_out' }] }] })
    const isDefault = ['claude', idOf('claude default'), undefined], isWork = ['claude', idOf('work'), undefined]
    expect([asked.sort(), asks.mock.calls]).toEqual([[['claude default', false], ['codex default', false], ['work', false]], [isDefault, isWork]])
    usage.work = { key: X, windows: [read(44, NOW + MINUTE / 2)] }
    asks.mockClear(); now += MINUTE / 2 - 1
    expect(await labelled(service)).toMatchObject([{}, { fiveHour: { usedPercent: 40 } }])
    expect(asks.mock.calls).toEqual([])
    now += 1
    expect(await labelled(service)).toMatchObject([{ fiveHour: { usedPercent: 10 } }, { fiveHour: { usedPercent: 44 } }])
    expect(asks.mock.calls).toEqual([isWork])
  })

  it('asks nobody again within the minute, when each account has said what is left of it', async () => {
    people = { 'claude default': signedIn(W), 'codex default': signedIn(X) }
    usage = { 'claude default': { key: W, windows: [read(10)] }, 'codex default': { key: X, windows: [read(10)] } }
    const service = started()
    await labelled(service)
    asked = []
    expect(await labelled(service)).toMatchObject([{ label: 'System default', fiveHour: { usedPercent: 10 } }])
    expect(asked).toEqual([])
    now += MINUTE
    await labelled(service)
    expect(asked).toHaveLength(2)
  })

  it('waits 5 s for what an engine does not say, then answers by what is known, and has the rest the next time', async () => {
    await link('work'); await link('slow')
    people = { work: signedIn(X) }; usage = { work: { key: X, windows: [read(40)] } }
    let answer: ((identity: Identity) => void) | undefined
    const service = started({ identities: { read: (account) => nameOf(account) === 'slow' ? new Promise((resolve) => { answer = resolve }) : Promise.resolve(people[nameOf(account)] ?? { state: 'out' }) } })
    await isLooked(service)
    await settled()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let came: Json[] | undefined
    const late = labelled(service).then((accounts) => { came = accounts })
    while (!answer) await new Promise((resolve) => setImmediate(resolve))
    await vi.advanceTimersByTimeAsync(4_999)
    expect(came).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    await late
    expect(came!.map(({ state }) => state)).toEqual(['signed_out', 'ready', 'unknown'])
    vi.useRealTimers()
    answer(signedIn(Y))
    await settled()
    expect((await labelled(service)).map(({ state }) => state)).toEqual(['signed_out', 'ready', 'ready'])
  })

  it('the next one right after the start is picked by the readings of them all, not by whether they were taken', async () => {
    await link('work')
    people = { 'claude default': signedIn(W), work: signedIn(X) }
    // System default is spent by its reading, which is the one thing that says so.
    usage = { 'claude default': { key: W, windows: [read(100)] }, work: { key: X, windows: [read(40)] } }
    expect(await started().ask('accounts_list', { labels: true, next: 'claude' })).toMatchObject({ next: { label: 'Account 1', fiveHour: { usedPercent: 40 } } })
  })

  it.each<[string, Asker]>([
    ['a guest', { local: false, owner: false, guest: 'kim@example.invalid' }],
    ['another account on a verified machine share', { local: false, owner: true }],
  ])('from %s is refused, and so is the next one', async (_, asker) => {
    await link('work')
    const rows = vi.fn(async () => [agent('one')]), service = started({ rows })
    await isLooked(service)
    rows.mockClear()
    for (const payload of [{ labels: true }, { labels: true, agentId: 'one' }, { labels: true, next: 'claude' }]) {
      expect(await service.ask('accounts_list', payload, asker)).toEqual({ error: 'OWNER_REQUIRED' })
    }
    expect([rows.mock.calls, asked]).toEqual([[], []])
  })

  it('names an account as every linked computer does, and one whose name has an @ or that no computer would keep by its number', async () => {
    for (const name of ['a', 'b', 'c', 'd']) await link(name)
    const C = 'c'.repeat(16)
    people = { a: signedIn(X), b: signedIn(Y), c: signedIn(C), d: signedIn(W) }
    other.answer = holds([], record(X, null, { number: { value: 7, at: 1 } }), record(Y, 'ada@example.invalid', { number: { value: 8, at: 1 } }),
      record(C, 'Wo\u001brk', { number: { value: 9, at: 1 } }), record(W, 'n'.repeat(65), { number: { value: 9, at: 1 } }))
    const service = started()
    await list(service)
    await settled()
    const labels = (await labelled(service)).map(({ label }) => label)
    expect(labels).toEqual(expect.arrayContaining(['System default', 'Account 7', 'Account 8']))
    expect(labels.slice(1).every((label) => /^Account [1-9][0-9]?$/.test(label))).toBe(true)
    expect(new Set(labels).size).toBe(5)
  })

  it('a limit that only another computer knows of, and one the person picked the account in spite of, which is none to a switch either', async () => {
    await link('work')
    people = { work: signedIn(X) }
    other.answer = async () => ({ at: now, cooldowns: [{ engine: 'claude', key: X, window: 'seven_day', until: NOW + 50 * HOUR, hitAt: NOW }], shared: [], accounts: [] })
    const service = started()
    await list(service)
    expect((await labelled(service))[1]).toMatchObject({ state: 'limited', limited: { by: 'week', until: NOW + 50 * HOUR } })
    await service.ask('accounts_update', { engine: 'claude', action: 'use', id: idOf('work') })
    expect((await labelled(service))[1]).toMatchObject({ state: 'ready', limited: null, newAgents: true })
    expect(await service.ask('accounts_list', { labels: true, next: 'claude' })).toMatchObject({ next: { label: 'Account 1' } })
  })

  it('has the running agents of each account once, by the name the core shows, in its own process and in the core\'s', async () => {
    await link('work')
    const there = { claudeHome: join(places(), 'work') }
    const all = [agent('one', there), agent('two', { ...there, displayName: '' }), agent('one', { ...there, active: false }), agent('three', { ...there, active: false })]
    const shown = fakeCore({ dataDir: join(root, 'data'), daemon: { machineId: () => '' }, agents: {
      all: () => all, displayName: (row) => (row as { displayName?: string }).displayName ?? '',
    } })
    const requests = startAccounts(shown, { codexUpdate: NO_UPDATE, home, now: () => now, env: async () => ({}), machines: async () => [], identities: { read: async () => ({ state: 'out' }) } })
    expect(claude(await inProcess(requests, { agentId: 'two' })).accounts[1]).toMatchObject({ agents: ['one', 'two'], moreAgents: 0, yours: true })
  })

  it('the next one is read afresh and shown with that reading, and nothing is kept of the choice', async () => {
    await link('work'); await link('spare')
    people = { 'claude default': { state: 'out' }, work: signedIn(X), spare: signedIn(Y) }
    usage = { work: { key: X, windows: [read(100)] }, spare: { key: Y, windows: [read(7)] } }
    const service = started({ rows: async () => [agent('one', { claudeHome: join(places(), 'spare') })] })
    await isUp(service)
    const kept = () => { try { return readFileSync(join(root, 'data', 'accounts-state.json'), 'utf8') } catch { return '' } }
    const before = kept()
    const spare = { label: 'Account 2', state: 'ready', fiveHour: { usedPercent: 7, resetsAt: NOW + 5 * HOUR }, readAt: NOW, agents: ['one'] }
    for (let i = 0; i < 2; i++) expect(await service.ask('accounts_list', { labels: true, next: 'claude' })).toMatchObject({ after: null, next: spare, firstReset: null })
    expect(await service.ask('accounts_list', { labels: true, next: 'claude', agentId: 'one' }))
      .toEqual({ labels: true, after: 'Account 2', next: null, firstReset: { label: 'Account 1', until: NOW + 5 * HOUR } })
    expect(kept()).toBe(before)
  })

  it('cannot be read: an error, never System default alone', async () => {
    const file = join(root, 'data', 'accounts.json')
    mkdirSync(file)
    expect(await started().ask('accounts_list', { labels: true })).toEqual({ error: 'INTERNAL' })
  })

  it('of 32 accounts holds no email, organization, plan, folder, id or key, nor does a line of the log', async () => {
    for (let i = 10; i < 42; i++) {
      await link(`planted-${i}`)
      people[`planted-${i}`] = signedIn(`${i}`.repeat(8), { email: `planted.${i}@example.invalid`, organization: 'planted Org', plan: 'planted' })
      usage[`planted-${i}`] = { key: `${i}`.repeat(8), windows: [read(i === 11 ? 100 : 40), read(40, NOW, { window: 'seven_day' })] }
    }
    const rows = Array.from({ length: 32 }, (_, i) => agent(`agent-${i}`, { claudeHome: join(places(), `planted-${i + 10}`), sessionId: SESSION }))
    const service = started({ rows: async () => rows })
    const accounts = (await list(service)).accounts as Json[]
    for (const { id } of accounts.slice(1, 9)) await service.ask('accounts_update', { engine: 'claude', action: 'rename', id, name: `planted.${id.slice(0, 4)}@example.invalid` })
    const answers = [
      await service.ask('accounts_list', { labels: true, agentId: 'agent-3' }), await service.ask('accounts_list', { labels: true, next: 'claude', agentId: 'agent-3' }),
      await service.ask('accounts_list', { labels: true, next: 'claude', agentId: 'planted' }),
    ]
    expect(claude(answers[0]).accounts).toHaveLength(33)
    // The one after its own, planted-13's: Account 5, by its number, as its name was an email.
    expect(answers[1]).toMatchObject({ labels: true, next: { label: 'Account 5' } })
    const text = JSON.stringify(answers) + logged.join('\n')
    expect(text).not.toMatch(/planted|@|example|accounts-service-/i)
    for (const { id, key } of accounts) for (const secret of [id, key]) if (secret) expect(text).not.toContain(secret)
  })
})

describe('a new agent on an account by its label', () => {
  const ask = (service: Service, payload: Json = {}, asker = HERE, closed?: AbortSignal) =>
    service.ask('accounts_list', { labels: true, engine: 'claude', start: 'Work', ...payload }, asker, closed)
  /** [over] beside two accounts that are signed in, Work in planted-work and Spare in planted-spare, with Spare in use. */
  async function named(over: Partial<AccountsDeps> = {}): Promise<Service> {
    await link('planted-work'); await link('planted-spare')
    people = { 'claude default': signedIn(W), 'planted-work': signedIn(X), 'planted-spare': signedIn(Y), ...people }
    usage = { 'claude default': { key: W, windows: [read(10)] }, 'planted-work': { key: X, windows: [read(40)] }, ...usage }
    const service = started(over)
    await list(service)
    for (const [name, label] of [['planted-work', 'Work'], ['planted-spare', 'Spare']]) {
      await service.ask('accounts_update', { engine: 'claude', action: 'rename', id: idOf(name), name: label })
    }
    await service.ask('accounts_update', { engine: 'claude', action: 'use', id: idOf('planted-spare') })
    asked = []; logged = []
    return service
  }

  it('that is being added is in no tool\'s list, is none to start on or to go to, and is never the next, until its sign-in ended well', async () => {
    const service = await named(), { account } = await service.ask('accounts_add', { engine: 'claude', creationId: 'c1' })
    stands = 'running'
    const labels = async () => claude(await service.ask('accounts_list', { labels: true })).accounts.map(({ label }: Json) => label)
    const label = `Account ${account.number}`
    expect(await labels()).toEqual(['System default', 'Work', 'Spare'])
    expect(await ask(service, { start: label })).toEqual({ error: 'UNKNOWN_ACCOUNT' })
    expect(await service.ask('accounts_list', { labels: true, next: 'claude' })).toMatchObject({ next: { label: expect.not.stringContaining(label) } })
    people[basename(account.home)] = signedIn('key-new')
    expect(await labels()).toEqual(['System default', 'Work', 'Spare'])
    stands = 'done'
    expect(await labels()).toEqual(['System default', 'Work', 'Spare', label])
    expect(await ask(service, { start: label })).toEqual({ labels: true, account: label, claudeHome: account.home })
  })

  it('has that account\'s folder, whatever the case and spaces, also for the person at another computer of theirs', async () => {
    const service = await named()
    const work = { labels: true, account: 'Work', claudeHome: join(places(), 'planted-work') }
    for (const start of ['Work', ' wORK ']) expect(await ask(service, { start })).toEqual(work)
    expect(await ask(service, {}, AWAY)).toEqual(work)
    expect(logged).toEqual([])
  })

  it('has none for System default, also with another account in use, and is the engine\'s own', async () => {
    people['codex default'] = signedIn(X)
    const service = await named()
    expect(await ask(service, { start: 'system default' })).toEqual({ labels: true, account: 'System default' })
    expect(await ask(service, { engine: 'codex', start: 'System default' })).toEqual({ labels: true, account: 'System default' })
    expect(await ask(service, { engine: 'codex' })).toEqual({ error: 'UNKNOWN_ACCOUNT' })
  })

  it('is read now, not from memory: who is signed in, and what is left', async () => {
    const service = await named()
    expect(await ask(service)).toMatchObject({ account: 'Work' })
    expect(asked).toEqual([['planted-work', true]])
    usage['planted-work'] = { key: X, windows: [read(100, NOW + 1)] }
    expect(await ask(service)).toEqual({ error: 'NO_ROOM', account: 'Work', resetsAt: NOW + 5 * HOUR })
    people['planted-work'] = { state: 'out' }
    expect(await ask(service)).toEqual({ error: 'SIGNED_OUT', account: 'Work' })
  })

  it.each<[string, Json, () => Promise<Service>, Json]>([
    ['no such label', { start: 'planted' }, named, { error: 'UNKNOWN_ACCOUNT' }],
    ['an empty one', { start: ' ' }, named, { error: 'UNKNOWN_ACCOUNT' }],
    ['a control character', { start: 'Work\u001b' }, named, { error: 'UNKNOWN_ACCOUNT' }],
    ['an email', { start: 'planted@example.invalid' }, named, { error: 'UNKNOWN_ACCOUNT' }],
    ['two with that label', {}, async () => {
      const service = await named()
      await service.ask('accounts_update', { engine: 'claude', action: 'rename', id: idOf('planted-spare'), name: 'WORK' })
      return service
    }, { error: 'SAME_LABEL' }],
    ['signed out', {}, async () => { people['planted-work'] = { state: 'out' }; return named() }, { error: 'SIGNED_OUT', account: 'Work' }],
    ['on an API key', {}, async () => { people['planted-work'] = { state: 'apiKey' }; return named() }, { error: 'SIGNED_OUT', account: 'Work' }],
    ['nobody can say who is signed in', {}, async () => {
      const service = await named()
      people['planted-work'] = { state: 'unknown' }
      return service
    }, { error: 'NOT_READY', account: 'Work' }],
    ['its folder is gone', {}, async () => {
      const service = await named()
      rmSync(join(places(), 'planted-work'), { recursive: true })
      people['planted-work'] = { state: 'missing' }
      return service
    }, { error: 'SIGNED_OUT', account: 'Work' }],
    ['at its limit', {}, async () => { usage['planted-work'] = { key: X, windows: [read(100)] }; return named() }, { error: 'NO_ROOM', account: 'Work', resetsAt: NOW + 5 * HOUR }],
    ['cooling down, as another computer says', {}, async () => {
      other.answer = async () => ({ at: now, cooldowns: [{ engine: 'claude', key: X, window: 'seven_day', until: NOW + 50 * HOUR, hitAt: NOW }], shared: [], accounts: [] })
      return named()
    }, { error: 'NO_ROOM', account: 'Work', resetsAt: NOW + 50 * HOUR }],
    ['accounts it can\'t read', {}, async () => {
      mkdirSync(join(root, 'data', 'accounts.json'))
      return started()
    }, { error: 'INTERNAL' }],
  ])('is refused, with no folder in it or in the log: %s', async (_, payload, given, answer) => {
    const service = await given(), got = await ask(service, payload)
    expect(got).toEqual(answer)
    expect(JSON.stringify(got) + logged.join('\n')).not.toMatch(/planted|@|accounts-service-/)
  })

  it('whose removal is under way is refused, though it is signed in still', async () => {
    let begun!: () => void, go!: () => void
    const leaving = new Promise<void>((resolve) => { begun = resolve }), gone = new Promise<void>((resolve) => { go = resolve })
    const service = started({ door: {
      ...CORE, usage: async () => null, endSignIn: async () => { begun(); await gone }, signInStands: async () => 'none',
    } })
    const { account } = await service.ask('accounts_add', { engine: 'claude', creationId: 'c1' })
    people[basename(account.home)] = signedIn(X)
    await list(service, { refresh: account.id })
    expect(await ask(service, { start: 'Account 1' })).toEqual({ labels: true, account: 'Account 1', claudeHome: account.home })
    const removed = service.ask('accounts_remove', { id: account.id })
    await leaving
    expect(await ask(service, { start: 'Account 1' })).toEqual({ error: 'SIGNED_OUT', account: 'Account 1' })
    go()
    await removed
  })

  it.each<Json>([{ engine: 'hermes' }, { engine: undefined }, { start: 7 }, { start: null }])('%j is no request', async (payload) => {
    expect(await ask(await named(), payload)).toEqual({ error: 'INVALID_REQUEST' })
  })

  it.each<[string, Asker]>([
    ['a guest', { local: false, owner: false, guest: 'kim@example.invalid' }],
    ['another account on a verified machine share', { local: false, owner: true }],
  ])('is not for %s, and nobody is asked', async (_, asker) => {
    const service = await named()
    expect(await ask(service, {}, asker)).toEqual({ error: 'OWNER_REQUIRED' })
    expect(asked).toEqual([])
  })
})

// One made before #5900 keeps its conversations in its own folder. The service brings them at its start, asking the core's
// rows whether an agent runs there: one that does could write a conversation as it moves (folders.ts).
describe('a Codex account an earlier release made, at a start (#5900)', () => {
  const ROLLOUT = join('sessions', '2026', '12', '22', 'rollout-2026-12-22T10-00-00-019b0000-0000-7000-8000-000000000001.jsonl')
  /** Its folder as that release left it: made by Harness, linked, and its `sessions` a folder of its own with a rollout. */
  const earlier = async (): Promise<string> => {
    const made = join(harnessPath('codex-profiles', home), '1')
    mkdirSync(dirname(join(made, ROLLOUT)), { recursive: true })
    writeFileSync(join(made, ROLLOUT), '{"a":1}\n')
    expect(await linkCodexProfile(made)).not.toHaveProperty('error')
    return made
  }
  const codex = (agentId: string, made: string, active: boolean) => ({ agentId, engine: 'codex', active, codexHome: made }) as AgentView
  /** A service whose System default is this case's own, never the run's home, and whose core lists [rows]. */
  const at = (...rows: AgentView[]): Service => started({ rows: async () => rows, env: async () => ({ PATH: '', CODEX_HOME: join(home, '.codex') }) })
  const history = (): string | undefined => logged.find((line) => line.includes('[accounts] codex history'))

  it("its conversations move into System default's once no agent that runs uses it", async () => {
    const made = await earlier()
    at(codex('a1', made, false))
    await vi.waitFor(() => { expect(history()).toBeDefined() })
    expect(readFileSync(join(home, '.codex', ROLLOUT), 'utf8')).toBe('{"a":1}\n')
    expect(realpathSync(join(made, 'sessions'))).toBe(realpathSync(join(home, '.codex', 'sessions')))
  })

  it('with an agent that runs there, nothing moves, and the next start brings them once it stopped', async () => {
    const made = await earlier()
    at(codex('a1', made, true))
    await vi.waitFor(() => { expect(history()).toContain('in use') })
    expect([lstatSync(join(made, 'sessions')).isSymbolicLink(), existsSync(join(home, '.codex', ROLLOUT))]).toEqual([false, false])
    logged = []
    at(codex('a1', made, false))
    await vi.waitFor(() => { expect(history()).toBeDefined() })
    expect(readFileSync(join(home, '.codex', ROLLOUT), 'utf8')).toBe('{"a":1}\n')
  })

  /** A service whose core says its agents only once it takes requests, as the accounts process's does (#6140). */
  const early = (connected: Promise<void>, reconnected: AccountsDeps['reconnected'] = () => {}, ...agents: AgentView[]): Service => {
    let up = false
    void connected.then(() => { up = true })
    return started({
      connected, reconnected, env: async () => ({ PATH: '', CODEX_HOME: join(home, '.codex') }),
      rows: async () => {
        if (!up) throw Object.assign(new Error('the core did not say its agents'), { code: 'AGENTS_UNREAD' })
        return agents
      },
    })
  }
  const histories = (): string[] => logged.filter((line) => line.includes('[accounts] codex history'))

  it('a core that takes requests only later: the move is made then, once, and nothing is asked of it before (#6140)', async () => {
    const made = await earlier()
    let connect = (): void => {}
    early(new Promise((resolve) => { connect = resolve }), () => {}, codex('a1', made, false))
    await vi.waitFor(() => { expect(logged).toContain('[accounts] setups wait for the core') })
    expect([histories(), logged.filter((line) => line.includes('AGENTS_UNREAD'))]).toEqual([[], []])
    connect()
    await vi.waitFor(() => { expect(histories()).toHaveLength(1) })
    expect(histories()[0]).toContain('moved 1')
    expect(readFileSync(join(home, '.codex', ROLLOUT), 'utf8')).toBe('{"a":1}\n')
  })

  it('a core that goes as the move asks for its agents, and comes back: made then, once (#6140)', async () => {
    const made = await earlier()
    const listeners: (() => void)[] = []
    let back = false
    started({
      reconnected: (listener) => { listeners.push(listener) }, env: async () => ({ PATH: '', CODEX_HOME: join(home, '.codex') }),
      rows: async () => {
        if (!back) throw Object.assign(new Error('the core did not say its agents'), { code: 'AGENTS_UNREAD' })
        return [codex('a1', made, false)]
      },
    })
    // Codex's history is left where it is, for the reason (codexHistory.ts).
    await vi.waitFor(() => { expect(histories()).toHaveLength(1) })
    expect(histories()[0]).toContain('AGENTS_UNREAD')
    back = true
    for (const listener of listeners) listener()
    await vi.waitFor(() => { expect(histories()).toHaveLength(2) })
    expect(histories()[1]).toContain('moved 1')
    expect(readFileSync(join(home, '.codex', ROLLOUT), 'utf8')).toBe('{"a":1}\n')
  })
})

describe('a part that fails', () => {
  const SECRET = 'ada@example.invalid in /Users/ada'
  const failing = async (): Promise<never> => { throw Object.assign(new Error(SECRET), { code: 'EMADEUP' }) }
  const lines = () => logged.filter((line) => line.includes('EMADEUP'))

  it.each<[string, Partial<AccountsDeps>]>([
    ['door', { door: { ...CORE, usage: failing, endSignIn: failing, signInStands: failing, moves: failing, look: failing } }],
    ['identity', { identities: { read: failing } }],
    ['exchange', { machines: failing }],
  ])('%s: one line by its kind, and the list comes all the same', async (_, over) => {
    await link('a'); await link('b')
    people = { a: signedIn(X), b: signedIn(Y) }
    const service = started(over)
    // The first one also sends the new accounts to the others.
    await list(service)
    await settled()
    logged = []; now += 2 * MINUTE
    expect((await list(service)).accounts).toHaveLength(3)
    expect(lines()).toHaveLength(1)
    expect(logged.join('\n')).not.toContain('ada')
  })

  it('environment: a login shell that failed is no error, and the list comes by what this process knows', async () => {
    await link('a'); await link('b')
    people = { a: signedIn(X), b: signedIn(Y) }
    const service = started({ env: failing })
    expect((await list(service)).accounts).toHaveLength(3)
    await settled()
    expect(lines()).toEqual([])
  })

  it('store: the same, and a change that could not be kept is an error', async () => {
    await link('a')
    const service = started()
    await list(service)
    rmSync(join(root, 'data'), { recursive: true })
    writeFileSync(join(root, 'data'), 'a file in the place of the folder')
    logged = []
    await link('b')
    people = { a: signedIn(X) }
    expect(rows(await list(service), 'key', 'state')).toEqual([[null, 'out'], [X, 'in']])
    expect(logged.filter((line) => line.startsWith('[accounts] key not kept'))).toHaveLength(1)
    expect(logged.filter((line) => line.startsWith('[accounts] folders not looked at'))).toHaveLength(1)
    expect(await service.ask('accounts_update', { engine: 'claude', action: 'rename', id: idOf('a'), name: 'Work' })).toEqual({ error: 'INTERNAL' })
  })

  it('store, whose file cannot be read now: the others are told nothing of who is signed in here, so they keep what they heard', async () => {
    await link('a')
    people = { a: signedIn(X) }
    await list(started())
    const file = join(root, 'data', 'accounts.json')
    renameSync(file, `${file}.kept`)
    mkdirSync(file)
    const service = started()
    const answer = await service.ask('accounts_sync')
    expect(answer).toEqual({ at: now, cooldowns: [], shared: [] })
    rmSync(file, { recursive: true })
    renameSync(`${file}.kept`, file)
    expect((await service.ask('accounts_sync')).accounts).toEqual([there(X)])
  })

  it('store, as it starts: one line, and it answers', async () => {
    rmSync(join(root, 'data'), { recursive: true })
    writeFileSync(join(root, 'data'), 'a file in the place of the folder')
    await link('a')
    const service = started()
    await vi.waitFor(() => expect(logged.filter((line) => line.startsWith('[accounts] folders not looked at'))).toHaveLength(1))
    expect((await service.ask('accounts_sync')).accounts).toEqual([])
  })

  it('no email, organization, name or folder is in a line of any request', async () => {
    const service = started()
    const { account } = await service.ask('accounts_add', { engine: 'claude', creationId: 'c1' })
    people = { [basename(account.home)]: signedIn(X) }
    await list(service)
    await service.ask('accounts_update', { engine: 'claude', action: 'rename', id: account.id, name: 'Secretname' })
    expect(logged.join('\n')).not.toMatch(/example|Secretname|accounts-service-/i)
  })
})

// An idle computer with a Codex agent stopped at its limit, and Codex's status runs hung, looked at both Codex folders' sign-ins
// every 32-37 s all night (#5999). Its open choice is made again, and every sign-in it needs read again, each time the service
// is touched, though nothing about any account was heard: the agent's row seen again, or another computer's limits that are
// already here. A choice is to be made again only when something new comes.
const STOPPED_AT = Date.parse('2026-12-18T03:51:27.111Z')
/** Codex's own refusal at its five-hour limit, as if written at [at]. */
const refusedByCodex = (at: number): string => {
  const by = Math.floor((at - STOPPED_AT) / 1000)
  return readFileSync(new URL('../accounts/__fixtures__/stops/codex-five-hour.jsonl', import.meta.url), 'utf8').split('\n').filter(Boolean).map((line) => {
    const row = JSON.parse(line)
    row.timestamp = new Date(Date.parse(row.timestamp) + by * 1000).toISOString()
    for (const field of ['started_at', 'completed_at']) if (typeof row.payload[field] === 'number') row.payload[field] += by
    for (const window of ['primary', 'secondary']) if (row.payload.rate_limits?.[window]) row.payload.rate_limits[window].resets_at += by
    return `${JSON.stringify(row)}\n`
  }).join('')
}

describe('an open choice, on an idle computer whose Codex sign-ins can\'t be read (#5999)', () => {
  const limit = { engine: 'claude', key: W, window: 'five_hour', until: Date.now() + 2 * HOUR, hitAt: Date.now() }
  const sync = (service: Service) => service.ask('accounts_sync', { at: now, cooldowns: [limit] }, AWAY)

  it.each<[string, (service: Service, row: AgentView) => unknown]>([
    ['its agent\'s row, seen again', (service, session) => { service.tell({ kind: 'running', session }) }],
    ['a limit another computer told before', (service) => sync(service)],
  ])('reads no sign-in again by %s every 30 s for 10 minutes', async (_, touch) => {
    switchOn = true
    now = Date.now()
    folder('.codex')
    const second = join(harnessPath('codex-profiles', home), 'second')
    mkdirSync(second, { recursive: true })
    await linkCodexProfile(second)
    onTestFinished(() => { rmSync(CODEX_LINKED, { force: true }) })
    // Known as the agent stopped: then neither folder can be told.
    people = { 'codex default': signedIn(X), second: { state: 'unknown' } }
    const path = join(home, '.codex', 'sessions', '2026', '12', '18', `${SESSION}.jsonl`)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, refusedByCodex(now))
    // A title of its own each time, as a look whose view changed.
    const row = (step: number): AgentView => ({
      agentId: 'cx', engine: 'codex', sessionId: SESSION, codexHome: join(home, '.codex'), claudeHome: null, model: null,
      transcriptPath: path, registeredAt: 1, active: true, frameEpoch: 'core:1', title: `${step}`,
    }) as AgentView
    const service = started()
    service.tell({ kind: 'running', session: row(0) })
    await vi.waitFor(() => expect(service.published).toEqual([['cx', { accountState: expect.objectContaining({ show: 'choice' }) }]]), { timeout: 10_000 })
    // Its limit is news: the choice is made again, and reads both folders.
    const both = [['codex default', false], ['second', false]]
    asked = []
    await sync(service)
    await vi.waitFor(() => expect(asked).toEqual(both), { timeout: 10_000 })
    people['codex default'] = { state: 'unknown' }
    asked = []
    for (let step = 1; step <= 20; step++) {
      now += 30_000
      await touch(service, row(step))
    }
    expect(asked).toEqual([])
    // A choice of an engine is made after all that one began before it: what the touches began is read before this limit's.
    await service.ask('accounts_sync', { at: now, cooldowns: [{ ...limit, key: Y }] }, AWAY)
    await vi.waitFor(() => expect(asked.length).toBeGreaterThanOrEqual(both.length), { timeout: 10_000 })
    expect(asked).toEqual(both)
    expect(service.published).toHaveLength(1)
  })
})

describe('a Codex started by hand, at its limit before the core has heard its folder (#6093)', () => {
  const SECOND = () => join(harnessPath('codex-profiles', home), 'second')
  const THIRD = () => join(harnessPath('codex-profiles', home), 'third')
  const inFolder = (name: string): string => join(name, 'sessions', '2026', '12', '18', `${SESSION}.jsonl`)
  /** As discovery binds a resume typed in a terminal: no folder, and the conversation in System default's, whose history they share. */
  const bound = (over: Partial<AgentView> = {}): AgentView => ({
    agentId: 'cx', engine: 'codex', sessionId: SESSION, codexHome: null, claudeHome: null, model: null, transcriptPath: inFolder(join(home, '.codex')),
    source: 'terminal-resume', registeredAt: 1, boundAt: 5, lastHookAt: 5, active: true, frameEpoch: 'core:1', ...over,
  }) as AgentView
  /** The same once its first hook said its folder. */
  const heard = (over: Partial<AgentView> = {}): AgentView => bound({ source: 'resume', lastHookAt: 9, codexHome: SECOND(), transcriptPath: inFolder(SECOND()), ...over })
  const profile = (name: string): string => profileId('codex', name)
  const shows = (service: Service, state: Json) =>
    vi.waitFor(() => expect(service.published.at(-1)).toEqual(['cx', { accountState: expect.objectContaining(state) }]), { timeout: 5_000 })

  beforeEach(async () => {
    now = Date.now()
    mkdirSync(dirname(inFolder(join(home, '.codex'))), { recursive: true })
    for (const made of [SECOND(), THIRD()]) {
      mkdirSync(made, { recursive: true })
      symlinkSync(join(home, '.codex', 'sessions'), join(made, 'sessions'), 'junction')
      await linkCodexProfile(made)
    }
    people = { 'codex default': { state: 'out' }, second: signedIn(X), third: signedIn(Y) }
    writeFileSync(inFolder(join(home, '.codex')), refusedByCodex(now))
  })
  /** Its stop was read by now: it is looked for 300 ms after the row came. */
  const readBy = () => new Promise((resolve) => setTimeout(resolve, 600))

  it('has the choice once the folder is heard, from its own account', async () => {
    const service = started()
    service.tell({ kind: 'running', session: bound() })
    await readBy()
    expect(service.published).toEqual([])
    service.tell({ kind: 'running', session: heard() })
    await shows(service, { show: 'choice', from: profile(SECOND()), to: profile(THIRD()) })
  })

  it('goes on by itself there, with the automatic setting on', async () => {
    switchOn = true
    const restart = vi.fn(CORE.restart)
    const service = started({ rows: async () => [heard()], door: {
      ...CORE, endSignIn: async () => {}, signInStands: async () => 'none', restart,
      usage: async (_engine, id) => id === profile(THIRD()) ? { key: Y, windows: [read(20, now, { resetsAt: now + HOUR })] } : null,
    } })
    service.tell({ kind: 'running', session: bound() })
    await readBy()
    expect(restart).not.toHaveBeenCalled()
    service.tell({ kind: 'running', session: heard() })
    await vi.waitFor(() => expect(restart).toHaveBeenCalledTimes(1), { timeout: 5_000 })
    expect(JSON.stringify(restart.mock.calls[0])).toContain(THIRD())
  })

  it('counts nothing for System default, signed in with room', async () => {
    people['codex default'] = signedIn(W)
    const service = started()
    service.tell({ kind: 'running', session: bound() })
    await readBy()
    expect(service.published).toEqual([])
    service.tell({ kind: 'running', session: heard() })
    await shows(service, { show: 'choice', from: profile(SECOND()) })
    const codex = (await service.ask('accounts_list')).engines[1]
    expect(Object.fromEntries(rows(codex, 'key', 'limitedUntil'))).toEqual({ [W]: null, [X]: expect.any(Number), [Y]: null })
  })

  it('on System default has its choice as its first hook is heard, which says no folder', async () => {
    people['codex default'] = signedIn(W)
    const service = started()
    service.tell({ kind: 'running', session: bound() })
    await readBy()
    service.tell({ kind: 'running', session: bound({ lastHookAt: 9 }) })
    await shows(service, { show: 'choice', from: idOf('codex default') })
  })

  // The core tells a row again at its next look at every pane, seconds later: a stop doesn't wait for that where it can ask.
  it('on System default has it at once where the core has its first hook already', async () => {
    people['codex default'] = signedIn(W)
    const service = started({ rows: async () => [bound({ lastHookAt: 9 })] })
    service.tell({ kind: 'running', session: bound() })
    await shows(service, { show: 'choice', from: idOf('codex default') })
  })

  it('waits for its row where the core has the folder already: a switch goes by the row', async () => {
    const service = started({ rows: async () => [heard()] })
    service.tell({ kind: 'running', session: bound() })
    await readBy()
    expect(service.published).toEqual([])
    service.tell({ kind: 'running', session: heard() })
    await shows(service, { show: 'choice', from: profile(SECOND()) })
  })

  it('that Harness launched on System default has it at once', async () => {
    people['codex default'] = signedIn(W)
    const service = started()
    service.tell({ kind: 'running', session: bound({ source: 'startup' }) })
    await shows(service, { show: 'choice', from: idOf('codex default') })
  })

  it('whose folder is never heard is taken for System default\'s after 30 s, and the log says so once', async () => {
    people['codex default'] = signedIn(W)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
    const service = started()
    service.tell({ kind: 'running', session: bound() })
    await readBy()
    expect(service.published).toEqual([])
    vi.advanceTimersByTime(30_000)
    await shows(service, { show: 'choice', from: idOf('codex default') })
    expect(logged.filter((line) => line.includes('folder not heard'))).toEqual(["[accounts] a Codex agent's folder not heard · its limit is taken for System default's"])
  })

  it('in another conversation by the time its folder is heard has no choice', async () => {
    const service = started()
    service.tell({ kind: 'running', session: bound() })
    await readBy()
    const other = '00000000-0000-4000-8000-000000000002'
    service.tell({ kind: 'running', session: heard({ sessionId: other, transcriptPath: inFolder(SECOND()).replace(SESSION, other) }) })
    await readBy()
    expect(service.published).toEqual([])
  })

  it('closed while its folder is waited for has no choice, and nothing is said of its folder', async () => {
    const service = started()
    service.tell({ kind: 'running', session: bound() })
    await readBy()
    service.tell({ kind: 'ended', agentId: 'cx' })
    await readBy()
    expect(service.published.filter(([, fields]) => fields.accountState)).toEqual([])
    expect(logged.filter((line) => line.includes('folder'))).toEqual([])
  })

  it('has its choice where the core doesn\'t say how it is now: its folder is waited for all the same', async () => {
    const service = started({ rows: async () => { throw new Error('the core starts again') } })
    service.tell({ kind: 'running', session: bound() })
    await vi.waitFor(() => expect(logged).toContain("[accounts] agent's folder not asked for · Error"), { timeout: 5_000 })
    expect(service.published).toEqual([])
    service.tell({ kind: 'running', session: heard() })
    await shows(service, { show: 'choice', from: profile(SECOND()), to: profile(THIRD()) })
  })

  describe('while its stop asks the core how it is now', () => {
    /** Its stop was read, and the core hasn't answered it yet. */
    const asking = async () => {
      let held: (() => void)[] | null = null
      const service = started({ rows: () => new Promise<AgentView[]>((resolve) => { held ? held.push(() => resolve([bound()])) : resolve([]) }) })
      await readBy()
      const waiting: (() => void)[] = held = []
      service.tell({ kind: 'running', session: bound() })
      await readBy()
      expect(waiting.length).toBeGreaterThan(0)
      return { service, answers: () => { held = null; for (const answer of waiting) answer() } }
    }

    it('and is told its folder has its choice then', async () => {
      const { service, answers } = await asking()
      service.tell({ kind: 'running', session: heard() })
      expect(service.published).toEqual([])
      answers()
      await shows(service, { show: 'choice', from: profile(SECOND()), to: profile(THIRD()) })
    })

    it('and is closed has none', async () => {
      const { service, answers } = await asking()
      service.tell({ kind: 'ended', agentId: 'cx' })
      answers()
      await readBy()
      expect(service.published.filter(([, fields]) => fields.accountState)).toEqual([])
    })
  })

  it('asked again by the person and refused again has the choice for the last refusal', async () => {
    const service = started()
    service.tell({ kind: 'running', session: bound() })
    await readBy()
    now += 60_000
    appendFileSync(inFolder(join(home, '.codex')), refusedByCodex(now))
    const last = stopIn('codex', 'cx', refusedByCodex(now).split('\n').filter(Boolean), null)!.stop!.id
    service.tell({ kind: 'running', session: bound({ lastTranscriptAt: now }) })
    await readBy()
    expect(service.published).toEqual([])
    service.tell({ kind: 'running', session: heard() })
    await shows(service, { show: 'choice', from: profile(SECOND()), to: profile(THIRD()), stop: last })
  })

  it('has its limit in the events by its own account', async () => {
    const service = started()
    service.tell({ kind: 'running', session: bound() })
    await readBy()
    service.tell({ kind: 'running', session: heard() })
    await shows(service, { show: 'choice' })
    const store = createAccountStore(join(root, 'data'), { now: () => now, home, env: async () => ({}) })
    await vi.waitFor(async () => { await store.look(); expect(store.events(now).map(({ kind, account }) => [kind, account])).toEqual([['limit', profile(SECOND())]]) }, { timeout: 5_000 })
  })
})

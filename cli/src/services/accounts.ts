/**
 * The person's Claude Code and Codex accounts: the folders each engine can be signed in under, who is signed in there, what
 * is left of each, and which one new agents start on. Its parts are in src/accounts/; this puts them together and answers
 * the apps, and the person's other computers (`accounts_sync`).
 *
 * In the edge host, and on Windows in the core's process. So nothing here holds the thread, and a part that fails is a log
 * line by its kind: never an email, an organization, a name or a folder. With no account at its limit nothing runs on a
 * timer, and with no account added nothing but the watch of each agent's transcript (accounts/watch.ts).
 *
 * An agent that stops at its account's limit is offered the next account on its own row (`accountState`), by ids alone, as
 * a guest may see that row.
 */
import { createChoices, type Choice } from '../accounts/choices.js'
import { accountMachines, isLinked } from '../accounts/computers.js'
import { createCoreDoor, type CoreDoor } from '../accounts/coreDoor.js'
import { createExchange, type ExchangeDeps } from '../accounts/exchange.js'
import { readSettings } from '../accounts/files.js'
import { createFolders, type FoldersDeps } from '../accounts/folders.js'
import { createIdentities } from '../accounts/identity.js'
import { offeredFolders, type Offered } from '../accounts/offered.js'
import { newest, untilOf } from '../accounts/rules.js'
import { isName } from '../accounts/shared.js'
import type { FoundStop } from '../accounts/stops.js'
import { createAccountStore, launchEnv, readAccountKeys } from '../accounts/store.js'
import type { Account, AccountEngine, Heard, Identity, SharedAccount, UsageWindow } from '../accounts/types.js'
import { createStopWatch } from '../accounts/watch.js'
import { openDaemon, whereFor } from '../agentClient/daemon.js'
import type { AgentView, Asker, CoreApi, ServiceRequest, ServiceRequests } from '../core/api.js'
import { accountHome } from '../lib/accountHome.js'
import { errorKind } from '../lib/log.js'
import { loginShellAnswers } from '../lib/loginShellEnv.js'
import { internalOnThrow } from './requestErrors.js'

/** The requests the accounts service answers, declared in core/api.ts for the core to route. */
export { ACCOUNTS_REQUESTS } from '../core/api.js'

const ENGINES: readonly AccountEngine[] = ['claude', 'codex']
/** A list asks the other computers when they were asked longer ago than this, and waits for them this long. */
const ASKED_MS = 60_000
const ASK_WAIT_MS = 1_000
/** An agent's stop asks them when they were asked longer ago than this: a limit they told of since is here already. */
const ASKED_FOR_STOP_MS = 10 * 60_000
/** How long a list waits for the engines: the core gives up on an answer after 30 s (core/serviceLinks.ts). */
const READ_WAIT_MS = 20_000
const INVALID = { error: 'INVALID_REQUEST' }

/** For this computer's person alone, at it or at another of theirs. `owner` is also true for who it is shared with. */
const ownAccount = (asker: Asker): boolean => asker.owner && (asker.local || asker.accountOwner === true)

export interface AccountsDeps extends Pick<ExchangeDeps, 'machines' | 'linked' | 'open'>, Pick<FoldersDeps, 'env' | 'shellAnswers' | 'identities'> {
  /** Every agent of this computer, the stopped ones too. */
  rows(): Promise<readonly AgentView[]>
  /** Once the daemon takes requests. */
  connected: Promise<void>
  door: Pick<CoreDoor, 'link' | 'usage' | 'endSignIn' | 'moves' | 'look'>
  home: string
  now(): number
}

/** What is known of one account since the service started: who is signed in, and the last reading taken here of it. */
interface Seen { identity: Identity; windows: UsageWindow[] }

/** [deps]: the real ones unless given. */
export function startAccounts(core: CoreApi, deps: Partial<AccountsDeps> = {}): ServiceRequests {
  const {
    now = Date.now, home = accountHome(), door = createCoreDoor(), env = launchEnv, shellAnswers = loginShellAnswers,
    identities = createIdentities({ readText: settingsThere, env }),
    rows = async () => core.agents.all(), connected = Promise.resolve(),
    machines = () => accountMachines(), linked = isLinked, open = (machineId: string) => openDaemon(whereFor(undefined), machineId),
  } = deps
  // The core's own id, as the usage service has it: an account by another id is one that usage_read doesn't know.
  // A login shell that failed or was slow is no error: all here go by what this process knows until it is asked again, a
  // minute later (lib/loginShellEnv.ts). An error itself still leaves a list; whoever else asks for it says so.
  const store = createAccountStore(core.dataDir, {
    machineId: core.daemon.machineId(), now, home, env: () => env().catch(() => process.env),
  })
  const folders = createFolders({ store, door, identities, dataDir: core.dataDir, env, shellAnswers, home })
  const exchange = createExchange({
    store, machines, linked, open, now, signedIn: async () => { store.requireRead(); return ENGINES.flatMap(signedIn) },
  })
  const seen = new Map<string, Seen>()
  /** The agents that run here, as the core last told of each. */
  const running = new Map<string, AgentView>()
  /** Those whose row says something of their account. */
  const marked = new Set<string>()
  const choices = createChoices({
    store, home, env, now,
    keys: () => readAccountKeys(core.dataDir),
    identity: async (account) => {
      const failures = createFailures()
      const { identity, changed } = await whoIs(account, false, failures)
      failures.log()
      exchange.send({ shared: changed })
      return identity
    },
    reading: async (engine, key) => {
      const windows = [...signedIn(engine), ...elsewhere(engine)].filter((each) => each.key === key).map((each) => each.windows)
      return windows.some((each) => each.length) ? newest(windows) : null
    },
    commands: async (row) => (await door.look(row)).commands,
    changed: mark,
    cooled: (cooldowns) => { exchange.send({ cooldowns: [...cooldowns] }) },
    allLimited: (engine) => { log(`no account left · ${engine}`) },
  })
  const watch = createStopWatch({ onStop: stopped, onAsked: choices.asked, log })

  /** Whose [account]'s folder is now. One not read yet, or that can't be, is whose it was. Null: nobody's. */
  function whose({ id, key }: Account): string | null {
    const identity = seen.get(id)?.identity
    if (identity?.state === 'in') return identity.key
    return !identity || identity.state === 'unknown' ? key : null
  }

  /** The accounts signed in here, each once, with its last reading. */
  function signedIn(engine: AccountEngine): Heard['accounts'] {
    const byKey = new Map<string, UsageWindow[][]>()
    for (const account of store.list(engine)) {
      const key = whose(account)
      if (key !== null) byKey.set(key, [...byKey.get(key) ?? [], seen.get(account.id)?.windows ?? []])
    }
    return [...byKey].map(([key, readings]) => ({ engine, key, windows: newest(readings) }))
  }

  /** What the other computers last said of the accounts signed in there. */
  const elsewhere = (engine: AccountEngine) => store.elsewhere().flatMap(({ machineId, accounts }) =>
    accounts.filter((each) => each.engine === engine).map((each) => ({ ...each, machineId })))

  /** Who is signed in to [account]'s folder, now known here and in the store. `changed`: the records, for the others. */
  async function whoIs(account: Account, fresh: boolean, failures: Failures): Promise<{ identity: Identity; changed: SharedAccount[] }> {
    const { id } = account
    const identity = await failures.of('identity not read', identities.read(account, fresh)) ?? { state: 'unknown' }
    const before = whose(account), kept = seen.get(id)?.windows ?? []
    // Nobody's, or unknown: the store keeps whose it was, so that the row still shows which account to sign in to.
    if (identity.state !== 'in') {
      seen.set(id, { identity, windows: identity.state === 'unknown' ? kept : [] })
      return { identity, changed: [] }
    }
    const { key } = identity
    seen.set(id, { identity, windows: before === key ? kept : [] })
    return { identity, changed: await failures.of('key not kept', store.setKey(id, key)) ?? [] }
  }

  /** Answers the records it changed, for the other computers. */
  async function read(account: Account, fresh: boolean, failures: Failures): Promise<SharedAccount[]> {
    const { id, engine } = account, { identity, changed } = await whoIs(account, fresh, failures)
    if (identity.state !== 'in') return changed
    const usage = await failures.of('usage not read', door.usage(engine, id))
    // The last report under that folder can be from before somebody else signed in there.
    if (usage?.key === identity.key) seen.set(id, { identity, windows: usage.windows })
    return changed
  }

  /** Reads [accounts], one at a time of each engine, as its status commands run one at a time anyway. */
  async function readAll(accounts: readonly Account[], failures: Failures, refresh?: unknown): Promise<void> {
    await within(READ_WAIT_MS, Promise.all(ENGINES.map(async (engine) => {
      const shared: SharedAccount[] = []
      for (const account of accounts) if (account.engine === engine) shared.push(...await read(account, account.id === refresh, failures))
      exchange.send({ shared })
    })))
    await exchange.read()
    choices.again()
  }

  /** What they hold may change a choice, whenever it comes. */
  const askOthers = (olderThanMs?: number): Promise<void> => exchange.ask(olderThanMs).then(choices.again)

  /** A stop at a limit, or what its transcript says in place of one. */
  async function stopped(found: FoundStop, row: AgentView): Promise<void> {
    // One whose limit is over offers nothing, so nothing is read for it.
    if (found.stop && untilOf(found.stop) > now()) {
      await connected
      const failures = createFailures()
      // A core from before this can't move an agent: it rings as it always did. One that doesn't say may be able to.
      const moves = await failures.of('core not asked', door.moves())
      if (moves === false) return
      await (fresh ??= freshen(failures).finally(() => { fresh = null }))
      failures.log()
    }
    await choices.stopped(found, row)
  }

  /** What is chosen by, made new once for all the agents that stop together. */
  let fresh: Promise<void> | null = null
  async function freshen(failures: Failures): Promise<void> {
    const asked = within(ASK_WAIT_MS, askOthers(ASKED_FOR_STOP_MS))
    await failures.of('folders not looked at', store.look())
    await readAll(all(), failures)
    await asked
  }

  /** Puts what that agent is offered on its row, or takes it off. */
  function mark(agentId: string): void {
    const row = running.get(agentId), state = choices.at(agentId)?.state
    if (!row || !state && !marked.has(agentId)) return
    if (state) marked.add(agentId)
    else marked.delete(agentId)
    core.agents.publishFrame?.(row, state ? { accountState: state } : {})
  }

  core.agents.follow?.((event) => {
    if (event.kind === 'running' && isEngine(event.session.engine)) {
      running.set(event.session.agentId, event.session)
      watch.row(event.session)
      mark(event.session.agentId)
    } else if (event.kind === 'ended') {
      running.delete(event.agentId)
      marked.delete(event.agentId)
      watch.ended(event.agentId)
      choices.asked(event.agentId)
    }
  }, { each: true, frames: true })

  /** What a person calls an account of theirs: its name, or the number it was given, or the engine's own login. */
  const nameOf = (its: { name: string | null; number: number | null } | null | undefined): string | null =>
    its ? its.name ?? (its.number === null ? 'System default' : `Account ${its.number}`) : null

  function choiceShown({ agentId, stop: { engine }, state, codex, elsewhere: key }: Choice): Record<string, unknown> {
    const named = (id: string | undefined) => nameOf(store.list(engine).find((account) => account.id === id))
    return { agentId, state, from: named(state.from), to: key ? nameOf(store.known(engine, key)) : named(state.to), codex }
  }

  const all = (): Account[] => ENGINES.flatMap((engine) => store.list(engine))

  async function list(refresh: unknown): Promise<Record<string, unknown>> {
    const failures = createFailures()
    const asked = within(ASK_WAIT_MS, askOthers(ASKED_MS))
    await failures.of('folders not looked at', store.look())
    await readAll(all(), failures, refresh)
    await asked
    return shown(failures)
  }

  async function shown(failures: Failures): Promise<Record<string, unknown>> {
    const offered = await Promise.all(ENGINES.map((engine) => failures.of('folders to offer not found',
      env().then((environment) => offeredFolders(engine, store.list(engine), { home, environment })))))
    failures.log()
    return { engines: ENGINES.map((engine, i) => engineShown(engine, offered[i] ?? [])) }
  }

  function engineShown(engine: AccountEngine, offered: Offered[]): Record<string, unknown> {
    const accounts = store.list(engine), keys = accounts.map(whose), inUse = store.inUse(engine).id
    const heard = elsewhere(engine), read = [...signedIn(engine), ...heard]
    // One model's week leaves the account its others, so it is in `usage` alone.
    const limits = store.limits(now()).filter((limit) => limit.engine === engine && limit.window !== 'model')
    const same = accounts.slice(1).find((_, i) => keys[0] !== null && keys[i + 1] === keys[0])
    return {
      engine,
      accounts: accounts.map(({ id, key: kept, number, name }, i) => {
        const key = keys[i], first = keys.indexOf(key)
        const identity = seen.get(id)?.identity ?? { state: 'unknown' as const }
        const { email, organization, plan } = identity.state === 'in' ? identity : { email: null, organization: null, plan: null }
        return {
          id, key: key ?? kept, number, name, email, organization, plan, state: identity.state, inUse: id === inUse,
          limitedUntil: limits.filter((limit) => limit.key === key).reduce<number | null>((last, { until }) => Math.max(last ?? 0, until), null),
          usage: newest(read.filter((each) => each.key === key).map((each) => each.windows)),
          ...(key !== null && first < i ? { sameAs: accounts[first].id } : {}),
        }
      }),
      newAgents: inUse, offered,
      ...(same && !store.isDismissed(engine) ? { sameAsDefault: same.id } : {}),
      notHere: notHere(engine, heard, new Set(accounts.flatMap((account) => [account.key, whose(account)]))),
    }
  }

  /** The accounts signed in on another computer and on no folder here. One that was never added on any has no name and no
   *  number to ask for it by: it is another computer's System default. */
  function notHere(engine: AccountEngine, heard: readonly { key: string; machineId: string }[], here: ReadonlySet<string | null>): Record<string, unknown>[] {
    return [...new Set(heard.map((each) => each.key))].filter((key) => !here.has(key)).flatMap((key) => {
      const known = store.known(engine, key)
      return known ? [{ key, ...known, computers: heard.filter((each) => each.key === key).map((each) => each.machineId) }] : []
    })
  }

  async function update({ engine, action, id, ids, name }: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (!isEngine(engine)) return INVALID
    let changed: Awaited<ReturnType<typeof store.rename>> = []
    if (action === 'order') {
      if (!Array.isArray(ids) || !ids.every(isText) || new Set(ids).size < ids.length) return INVALID
      changed = await store.order(engine, ids)
    } else if (action === 'rename') {
      if (!isText(id) || !(name === null || typeof name === 'string' && isName(name.trim()))) return INVALID
      changed = await store.rename(id, name)
    } else if (action === 'use') {
      if (!isText(id)) return INVALID
      if (!await store.use(engine, id)) changed = null
    } else if (action === 'dismiss') await store.dismiss(engine)
    else return INVALID
    if (!changed) return { error: 'NOT_FOUND' }
    exchange.send({ shared: changed })
    choices.again()
    // From memory, so that a name shows at once: only what nobody has read since the service started is.
    const failures = createFailures()
    const unread = all().filter((account) => !seen.has(account.id))
    if (unread.length) await readAll(unread, failures)
    return shown(failures)
  }

  function add({ engine, creationId, path }: Record<string, unknown>): ReturnType<ServiceRequest> {
    if (!isEngine(engine)) return INVALID
    if (isText(creationId) && path === undefined) return folders.make(engine, creationId)
    if (isText(path) && creationId === undefined) return folders.link(engine, path)
    return INVALID
  }

  async function remove({ id }: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (!isText(id)) return INVALID
    const answer = await folders.remove(id, await rows())
    // Added again, it is read again.
    if ('ok' in answer) {
      seen.delete(id)
      choices.again()
    }
    return answer
  }

  void (async () => {
    await store.look()
    await connected
    if (ENGINES.some((engine) => store.list(engine).length > 1)) await askOthers()
  })().catch((error) => log(`folders not looked at · ${errorKind(error)}`))
  void connected.then(async () => { await store.onlyAgents((await rows()).map(({ agentId }) => agentId)) })
    .catch((error) => log(`agents not looked at · ${errorKind(error)}`))

  const own = (type: string, answer: ServiceRequest): ServiceRequests => ({
    [type]: internalOnThrow(type, (payload, asker, closed) => ownAccount(asker) ? answer(payload, asker, closed) : { error: 'OWNER_REQUIRED' }),
  })
  return {
    ...own('accounts_list', ({ refresh }) => list(refresh)),
    ...own('accounts_update', update),
    ...own('accounts_add', add),
    ...own('accounts_remove', remove),
    ...own('accounts_sync', async (payload) => {
      const answer = await exchange.take(payload)
      if (payload.cooldowns !== undefined) choices.again()
      return { ...answer }
    }),
    ...own('accounts_choices', () => ({ choices: choices.all().map(choiceShown) })),
  }
}

const log = (line: string): void => console.log(`[accounts] ${line}`)
const isEngine = (value: unknown): value is AccountEngine => ENGINES.includes(value as AccountEngine)
const isText = (value: unknown): value is string => typeof value === 'string' && value !== ''

/** The one reader of JSON and TOML, with no file as none. */
const settingsThere = (path: string): Promise<string | null> => readSettings(path).catch((error: NodeJS.ErrnoException) => {
  if (error.code === 'ENOENT') return null
  throw error
})

/** Once [work] has ended, or [ms] are over. It goes on by itself then, and what it finds is in the next list. */
async function within(ms: number, work: Promise<unknown>): Promise<void> {
  let timer: NodeJS.Timeout | undefined
  try { await Promise.race([work, new Promise((resolve) => { timer = setTimeout(resolve, ms) })]) } finally { clearTimeout(timer) }
}

/** What failed while a list was made: one line by its kind, however many accounts it failed for. */
interface Failures {
  /** [work]'s answer, or undefined when it failed. */
  of<T>(what: string, work: Promise<T>): Promise<T | undefined>
  log(): void
}

function createFailures(): Failures {
  const counts = new Map<string, number>()
  return {
    of: (what, work) => work.catch((error) => {
      const line = `${what} · ${errorKind(error)}`
      counts.set(line, (counts.get(line) ?? 0) + 1)
      return undefined
    }),
    log: () => { for (const [line, count] of counts) log(`${line} · ${count}`) },
  }
}

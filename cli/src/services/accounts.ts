/**
 * The person's Claude Code and Codex accounts: the folders each engine can be signed in under, who is signed in there, what
 * is left of each, and which one new agents start on. Its parts are in src/accounts/; this puts them together and answers
 * the apps, and the person's other computers (`accounts_sync`).
 *
 * In the edge host, and on Windows in the core's process. So nothing here holds the thread, and a part that fails is a log
 * line by its kind: never an email, an organization, a name or a folder. Nothing runs on a timer. With no account added,
 * nothing runs until somebody asks.
 */
import { accountMachines, isLinked } from '../accounts/computers.js'
import { createCoreDoor, type CoreDoor } from '../accounts/coreDoor.js'
import { createExchange, type ExchangeDeps } from '../accounts/exchange.js'
import { readSettings } from '../accounts/files.js'
import { createFolders, type FoldersDeps } from '../accounts/folders.js'
import { createIdentities } from '../accounts/identity.js'
import { offeredFolders, type Offered } from '../accounts/offered.js'
import { newest } from '../accounts/rules.js'
import { isName } from '../accounts/shared.js'
import { createAccountStore, launchEnv } from '../accounts/store.js'
import type { Account, AccountEngine, Heard, Identity, SharedAccount, UsageWindow } from '../accounts/types.js'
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
/** How long a list waits for the engines: the core gives up on an answer after 30 s (core/serviceLinks.ts). */
const READ_WAIT_MS = 20_000
const INVALID = { error: 'INVALID_REQUEST' }

/** For this computer's person alone, at it or at another of theirs. `owner` is also true for who it is shared with. */
const ownAccount = (asker: Asker): boolean => asker.owner && (asker.local || asker.accountOwner === true)

export interface AccountsDeps extends Pick<ExchangeDeps, 'machines' | 'linked' | 'open'>, Pick<FoldersDeps, 'env' | 'shellAnswers' | 'identities'> {
  /** Every agent of this computer, the stopped ones too, as the core lists them ([eachOnce]). */
  rows(): Promise<readonly AgentView[]>
  /** Once the daemon takes requests. */
  connected: Promise<void>
  door: CoreDoor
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

  /** Who is signed in to the account [id]. What its engine said stands for a minute (accounts/identity.ts), and its folder
   *  can go in that time: then the look says so, here as for a new agent's start ([newAgents]). */
  const identityOf = (id: string): Identity =>
    store.isThere(id) ? seen.get(id)?.identity ?? { state: 'unknown' } : { state: 'missing' }

  /** Whose [account]'s folder is now. One not read yet, or that can't be, is whose it was. Null: nobody's. */
  function whose({ id, key }: Account): string | null {
    const identity = identityOf(id)
    if (identity.state === 'in') return identity.key
    return identity.state === 'unknown' ? key : null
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

  /** Answers the records it changed, for the other computers. */
  async function read(account: Account, fresh: boolean, failures: Failures): Promise<SharedAccount[]> {
    const { id, engine } = account
    const identity = await failures.of('identity not read', identities.read(account, fresh)) ?? { state: 'unknown' }
    const before = whose(account), kept = seen.get(id)?.windows ?? []
    // Nobody's, or unknown: the store keeps whose it was, so that the row still shows which account to sign in to.
    if (identity.state !== 'in') {
      seen.set(id, { identity, windows: identity.state === 'unknown' ? kept : [] })
      return []
    }
    const { key } = identity
    seen.set(id, { identity, windows: before === key ? kept : [] })
    const changed = await failures.of('key not kept', store.setKey(id, key)) ?? []
    const usage = await failures.of('usage not read', door.usage(engine, id))
    // The last report under that folder can be from before somebody else signed in there.
    if (usage?.key === key) seen.set(id, { identity, windows: usage.windows })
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
  }

  const all = (): Account[] => ENGINES.flatMap((engine) => store.list(engine))

  async function list(refresh: unknown): Promise<Record<string, unknown>> {
    const failures = createFailures()
    const asked = within(ASK_WAIT_MS, exchange.ask(ASKED_MS))
    await failures.of('folders not looked at', store.look())
    await readAll(all(), failures, refresh)
    await asked
    return shown(failures)
  }

  /** Where new agents start, for an app about to start one: the store's word alone, so that it comes at once. A picked
   *  account whose folder is gone is said to be, and the look throws while the accounts can't be read: System default is
   *  answered only where it is the one in use. */
  async function newAgents(): Promise<Record<string, unknown>> {
    await store.look()
    return { engines: ENGINES.map((engine) => {
      const { account: { id, home: folder, name, number }, there } = store.picked(engine)
      return { engine, newAgents: id, ...(there ? { newAgentsHome: folder } : { missing: true, name, number }) }
    }) }
  }

  async function shown(failures: Failures): Promise<Record<string, unknown>> {
    const offered = await Promise.all(ENGINES.map((engine) => failures.of('folders to offer not found',
      env().then((environment) => offeredFolders(engine, store.list(engine), { home, environment })))))
    failures.log()
    return { engines: ENGINES.map((engine, i) => engineShown(engine, offered[i] ?? [])) }
  }

  function engineShown(engine: AccountEngine, offered: Offered[]): Record<string, unknown> {
    const accounts = store.list(engine), keys = accounts.map(whose), inUse = store.picked(engine).account.id
    const heard = store.elsewhere().flatMap(({ machineId, accounts: said }) =>
      said.filter((each) => each.engine === engine).map((each) => ({ ...each, machineId })))
    const read = [...signedIn(engine), ...heard]
    // One model's week leaves the account its others, so it is in `usage` alone.
    const limits = store.limits(now()).filter((limit) => limit.engine === engine && limit.window !== 'model')
    const same = accounts.slice(1).find((_, i) => keys[0] !== null && keys[i + 1] === keys[0])
    return {
      engine,
      accounts: accounts.map(({ id, key: kept, number, name }, i) => {
        const key = keys[i], first = keys.indexOf(key)
        const identity = identityOf(id)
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
    const answer = await folders.remove(id, eachOnce(await rows()))
    // Added again, it is read again.
    if ('ok' in answer) seen.delete(id)
    return answer
  }

  void (async () => {
    await store.look()
    await connected
    if (ENGINES.some((engine) => store.list(engine).length > 1)) await exchange.ask()
  })().catch((error) => log(`folders not looked at · ${errorKind(error)}`))

  const own = (type: string, answer: ServiceRequest): ServiceRequests => ({
    [type]: internalOnThrow(type, (payload, asker, closed) => ownAccount(asker) ? answer(payload, asker, closed) : { error: 'OWNER_REQUIRED' }),
  })
  return {
    ...own('accounts_list', ({ newAgents: only, refresh }) => only === true ? newAgents() : list(refresh)),
    ...own('accounts_update', update),
    ...own('accounts_add', add),
    ...own('accounts_remove', remove),
    ...own('accounts_sync', async (payload) => ({ ...await exchange.take(payload) })),
  }
}

const log = (line: string): void => console.log(`[accounts] ${line}`)
const isEngine = (value: unknown): value is AccountEngine => ENGINES.includes(value as AccountEngine)
const isText = (value: unknown): value is string => typeof value === 'string' && value !== ''

/** One row an agent. The core lists the running ones, then every saved record, and from an agent's first conversation it has
 *  one of a running agent too (core/agents/bind.ts): the running row says where it is now. Not of a pane that is a shell by
 *  now: there the record alone says which account the conversation is on. */
function eachOnce(rows: readonly AgentView[]): AgentView[] {
  const agents = new Map<string, AgentView>()
  for (const row of rows) {
    const key = `${row.agentId} ${row.engine}`
    if (!agents.has(key)) agents.set(key, row)
  }
  return [...agents.values()]
}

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

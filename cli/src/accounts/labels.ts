/**
 * The accounts as the tools of the person's agents see them: by their labels, with what is left of each and who runs on it.
 * An answer is built field by field, and has nothing else of an account: no email, organization, plan, folder, id or key.
 *
 * What was never read, or over a minute ago, is read first, as the apps' list does it, and waited for a little: else there is
 * nothing to show just after the service started, for a person who never opens the app, and the next account is picked by
 * readings that nobody took. The next account is the switch's own choice.
 */
import type { AgentView } from '../core/api.js'
import { errorKind } from '../lib/log.js'
import { accountOf, homeOf } from './choices.js'
import { isHeldByHistory, startable, switchable } from './ownHistory.js'
import { tailOf } from './files.js'
import { blocked, fromReading, nextAccount, untilOf, type Candidate } from './rules.js'
import { isName } from './shared.js'
import { stopIn } from './stops.js'
import type { AccountStore, DefaultsDeps } from './store.js'
import type { createSwitcher } from './switcher.js'
import type { Account, AccountEngine, Cooldown, Identity, UsageWindow } from './types.js'

const ENGINES: readonly AccountEngine[] = ['claude', 'codex']
/** How many agents of an account are named. */
export const AGENTS_MAX = 20
/** How long the next account is waited for: the core gives up on an answer after 30 s (core/serviceLinks.ts). */
const NEXT_MS = 25_000

/** A window's last reading. Null where there is none, or its reset has passed. */
export interface LabelledWindow { usedPercent: number; resetsAt: number | null }

/** The only shape of an account a tool is given. */
export interface LabelledAccount {
  label: string
  /** `limited`: at its limit or cooling down, which are one thing here. `unknown`: its engine didn't say, or not yet. */
  state: 'ready' | 'limited' | 'signed_out' | 'no_subscription' | 'missing' | 'unknown'
  fiveHour: LabelledWindow | null
  week: LabelledWindow | null
  /** Of the two windows shown, when the older one was read. */
  readAt: number | null
  /** Of two limits, the later to end. */
  limited: { by: '5h' | 'week'; until: number } | null
  /** Only agents on that model are kept off it. */
  limitedModels: { model: string; until: number }[]
  /** Those that run, by the names `harness ps` has for them, and how many more there are. No guest's. */
  agents: string[]
  moreAgents: number
  /** New agents start on it. */
  newAgents: boolean
  /** The agent that asks runs on it. */
  yours: boolean
  /** The person keeps it for other work: no "next" takes it. Left out when it isn't. */
  paused?: true
  /** Why it is `unknown`, in the service's words (accounts/identity.ts). Left out where there are none. */
  unknownLine?: string
}

export interface LabelDeps extends DefaultsDeps {
  store: Pick<AccountStore, 'look' | 'list' | 'picked' | 'cooldowns' | 'paused'>
  /** Every agent of this computer, each once, as the core says now. */
  rows(): Promise<readonly AgentView[]>
  nameOf(row: AgentView): string
  /** Who was signed in when last read. Asks nobody. */
  identity(id: string): Identity
  /** The last reading of an account, from whichever computer. Null: none. */
  reading(engine: AccountEngine, key: string): Promise<readonly UsageWindow[] | null>
  /** Whether an account is being taken off now. */
  leaving(id: string): boolean
  /** Reads each account that `identity` and `reading` have nothing of, or nothing of the last minute. It waits 5 s at most, and
   *  never rejects. */
  renew(): Promise<void>
  /** These two ask the engine, and what they find is in `identity` and `reading` from then on. */
  readNow(account: Account): Promise<Identity>
  read(account: Account): Promise<void>
  next: ReturnType<typeof createSwitcher>['next']
  now(): number
  log(line: string): void
}

/** What a tool calls an account: never an email. A name with an `@` in it counts as none, and so does one that no computer
 *  would keep. */
export function labelOf({ home, name, number }: Pick<Account, 'home' | 'name' | 'number'>): string {
  if (home === null) return 'System default'
  return name !== null && isName(name) && !name.includes('@') ? name : `Account ${number}`
}

const isCalled = (account: Account, label: string): boolean => labelOf(account).toLowerCase() === label.trim().toLowerCase()

/** The account a tool means by [label], whatever its case and outer spaces: none that is being added, as no list shows it. Folders
 *  with one key are one account: the first of them that is signed in, else the first. */
export function byLabel(accounts: readonly Account[], label: string, isIn: (account: Account) => boolean): Account | 'none' | 'several' {
  const called = accounts.filter((account) => !account.adding && isCalled(account, label))
  if (!called.length) return 'none'
  if (!called.every((account) => isSame(account, called[0]))) return 'several'
  return called.find(isIn) ?? called[0]
}

/** Whether both are one account to a tool: one folder, or two with one key and one label. */
const isSame = (a: Account, b: Account): boolean => a.id === b.id || a.key !== null && a.key === b.key && isCalled(a, labelOf(b))

/** Whether the agent of [row] can be on an account of the person's: not a guest's, nor one on a local, shared or API model. */
export const isOnOne = ({ guest, grid, gateway }: AgentView): boolean => !guest && !grid && !gateway

/** The agents that run on each account of the person's, by its id. Agents in one home are on one account, so each home is looked
 *  at once. One that can't be told is on none, and the log says how many by kind. */
export async function agentsOn(rows: readonly AgentView[], { store, log, ...defaults }: DefaultsDeps & {
  store: Pick<AccountStore, 'list'>; log(line: string): void
}): Promise<Map<string, AgentView[]>> {
  const homes = new Map<string, Promise<Account | null>>(), on = new Map<string, AgentView[]>(), failures = new Map<string, number>()
  for (const row of rows) {
    const { engine, active, claudeHome, codexHome, transcriptPath } = row
    if (!active || !isEngine(engine) || !isOnOne(row)) continue
    const home = JSON.stringify([engine, claudeHome, codexHome, !transcriptPath, homeOf(row)])
    const asked = homes.get(home) ?? accountOf(row, store.list(engine), defaults)
    homes.set(home, asked)
    try {
      const account = await asked
      if (account) on.set(account.id, [...on.get(account.id) ?? [], row])
    } catch (error) {
      const kind = errorKind(error)
      failures.set(kind, (failures.get(kind) ?? 0) + 1)
    }
  }
  for (const [kind, count] of failures) log(`agents' accounts not found · ${kind} · ${count}`)
  return on
}

export function createLabels(deps: LabelDeps): {
  /** Answers `accounts_list { labels: true, agentId? }` with every account, and with `next` the account an agent of that engine
   *  would be switched to now. Rejects when the accounts or the agents can't be read. */
  answer(payload: Record<string, unknown>): Promise<Record<string, unknown>>
  /** The accounts there are to go to, or [forNew] to start an agent on, each with whose it was when last read. Asks nobody. */
  candidates(engine: AccountEngine, forNew?: boolean): Promise<Candidate[]>
} {
  const { store, now, log } = deps
  /** Those there are to a tool: none that is being added. */
  const listed = (engine: AccountEngine): Account[] => store.list(engine).filter((account) => !account.adding)

  /** The account whose [folders] these are. */
  async function labelled(folders: readonly Account[], on: ReadonlyMap<string, readonly AgentView[]>, agentId?: string): Promise<LabelledAccount> {
    const account = folders.find(({ id }) => deps.identity(id).state === 'in') ?? folders[0]
    const { engine } = account, identity = deps.identity(account.id), { state } = identity, key = lastKey(account), at = now()
    const windows = key === null ? [] : await deps.reading(engine, key) ?? []
    const limits = key === null ? [] : [...store.cooldowns(at), ...fromReading(engine, key, windows, at).cool].filter((each) => each.key === key)
    const limit = key === null ? null : blocked(key, null, limits, at)
    const its = (name: UsageWindow['window']) => windows.find((each) => each.window === name && untilOf(each) > at)
    const five = its('five_hour'), week = its('seven_day')
    const agents = folders.flatMap(({ id }) => deps.identity(id).state === 'apiKey' ? [] : on.get(id) ?? [])
    // By whose it was too, as the app's list: one signed out stays paused.
    const listed = key ?? account.key, shownAs = limit ? 'limited' : STATES[state]
    return {
      label: labelOf(account), state: shownAs,
      fiveHour: shown(five), week: shown(week),
      readAt: five || week ? Math.min(...[five, week].map((each) => each?.at ?? Infinity)) : null,
      limited: limit && { by: limit.window === 'five_hour' ? '5h' : 'week', until: limit.until },
      limitedModels: modelsOf(limits),
      agents: agents.slice(0, AGENTS_MAX).map((row) => deps.nameOf(row) || row.agentId.slice(0, 8)),
      moreAgents: Math.max(0, agents.length - AGENTS_MAX),
      newAgents: folders.some(({ id }) => id === store.picked(engine).account.id),
      yours: agents.some((row) => row.agentId === agentId),
      ...(listed !== null && store.paused(engine).has(listed) ? { paused: true as const } : {}),
      ...(shownAs === 'unknown' && identity.state === 'unknown' && identity.unknownLine ? { unknownLine: identity.unknownLine } : {}),
    }
  }

  /** Whose [account]'s folder is as last read. One not read yet, or that can't be, is whose it was. Null: nobody's. */
  function lastKey({ id, key }: Account): string | null {
    const identity = deps.identity(id)
    return identity.state === 'in' ? identity.key : identity.state === 'unknown' ? key : null
  }

  async function list(agentId: string | undefined): Promise<Record<string, unknown>> {
    await store.look()
    await deps.renew()
    const on = await agentsOn(await deps.rows(), deps)
    return { labels: true, engines: await Promise.all(ENGINES.map(async (engine) => {
      const accounts = listed(engine), firsts = accounts.filter((account, i) => accounts.findIndex((each) => isSame(each, account)) === i)
      return { engine, accounts: await Promise.all(firsts.map((first) => labelled(accounts.filter((each) => isSame(each, first)), on, agentId))) }
    })) }
  }

  /** The account of the agent that is to be moved, and the model it runs, or why it can't be. */
  async function from(engine: AccountEngine, agentId: string, rows: readonly AgentView[]): Promise<{ account: Account; model: string | null } | { error: string }> {
    const row = rows.find((each) => each.agentId === agentId && each.active)
    if (!row) return { error: 'NOT_FOUND' }
    if (row.guest) return { error: 'NOT_YOURS' }
    if (row.engine !== engine || !isOnOne(row)) return { error: 'NO_ACCOUNTS' }
    const failed = (what: string) => (error: unknown): null => { log(`${engine} ${what} · ${errorKind(error)}`); return null }
    const account = await accountOf(row, store.list(engine), deps).catch(failed("agent's account not found"))
    if (!account) return { error: 'BUSY' }
    const lines = row.transcriptPath === null ? null : await tailOf(row.transcriptPath).catch(failed('turn not read'))
    return { account, model: (lines && stopIn(engine, agentId, lines, row.model)?.model) ?? row.model }
  }

  /** Where the switch would go from [leaves], asked as it asks, and by what is known once [late] ends. */
  async function choice(engine: AccountEngine, leaves: { account: Account; model: string | null } | null, late: Promise<null>):
    Promise<ReturnType<typeof nextAccount> | { error: string }> {
    const whose = (identity: Identity | null): Parameters<typeof nextAccount>[0] | { error: string } => {
      if (!identity) return { key: null, model: null }
      if (identity.state === 'apiKey') return { error: 'NO_ACCOUNTS' }
      // Signed out, it is still the account the agent runs on. Nobody ever read signed in there: it has no login to leave (#6005).
      const key = identity.state === 'in' ? identity.key : leaves!.account.key
      return key === null && identity.state !== 'out' ? { error: 'BUSY' } : { key, model: leaves!.model, on: leaves!.account.id }
    }
    const afresh = async () => {
      await deps.renew()
      const left = whose(leaves && await deps.readNow(leaves.account))
      if ('error' in left) return left
      const next = await deps.next(engine, left)
      if (next.to) await deps.read(next.to)
      return next
    }
    const known = async () => {
      const left = whose(leaves && deps.identity(leaves.account.id))
      return 'error' in left ? left : nextAccount(left, await candidates(engine), store.cooldowns(now()), now(), store.paused(engine))
    }
    return await Promise.race([afresh(), late]) ?? known()
  }

  // One the switch would not take is no next account either (ownHistory.ts).
  const candidates = async (engine: AccountEngine, forNew = false): Promise<Candidate[]> => {
    const there = listed(engine).filter(({ id }) => !deps.leaving(id)).map((account) => ({ account }))
    return Promise.all((await (forNew ? startable(there) : switchable(there, deps))).map(async ({ account }): Promise<Candidate> => {
      const key = lastKey(account)
      return key === null ? { account, identity: { state: 'out' }, windows: null }
        : { account, identity: { state: 'in', key, email: null, organization: null, plan: null }, windows: await deps.reading(engine, key) }
    }))
  }

  async function next(engine: AccountEngine, agentId: string | undefined): Promise<Record<string, unknown>> {
    let timer: NodeJS.Timeout | undefined
    const late = new Promise<null>((resolve) => { timer = setTimeout(resolve, NEXT_MS, null) })
    try {
      await store.look()
      const rows = await deps.rows(), leaves = agentId === undefined ? null : await from(engine, agentId, rows)
      if (leaves && 'error' in leaves) return leaves
      // Its conversation can't go along to any other, so none is its next (#6416).
      if (leaves && await isHeldByHistory(leaves.account, deps).catch(() => false)) return { labels: true, after: labelOf(leaves.account), next: null, firstReset: null }
      const on = await agentsOn(rows, deps), found = await choice(engine, leaves, late)
      if ('error' in found) return found
      const { to } = found
      return {
        labels: true, after: leaves && labelOf(leaves.account),
        next: to && await labelled([to, ...store.list(engine).filter((each) => each.id !== to.id && isSame(each, to))], on),
        firstReset: found.to || !found.firstReset ? null : { label: labelOf(found.firstReset.account), until: found.firstReset.until },
        ...(found.to === null && found.paused ? { paused: true } : {}),
      }
    } finally { clearTimeout(timer) }
  }

  return {
    async answer({ next: engine, agentId }) {
      if (agentId !== undefined && (typeof agentId !== 'string' || !agentId)) return INVALID
      if (engine === undefined) return list(agentId)
      return isEngine(engine) ? next(engine, agentId) : INVALID
    },
    candidates,
  }
}

const INVALID = { error: 'INVALID_REQUEST' }
const STATES: Record<Identity['state'], LabelledAccount['state']> = { in: 'ready', out: 'signed_out', apiKey: 'no_subscription', missing: 'missing', unknown: 'unknown' }
const isEngine = (value: unknown): value is AccountEngine => ENGINES.includes(value as AccountEngine)
const shown = (read: UsageWindow | undefined): LabelledWindow | null => read ? { usedPercent: read.usedPercent, resetsAt: read.resetsAt } : null

/** Each model whose own week is spent, and until when. */
function modelsOf(limits: readonly Cooldown[]): LabelledAccount['limitedModels'] {
  const until = new Map<string, number>()
  for (const each of limits) if (each.window === 'model' && each.model !== undefined) until.set(each.model, Math.max(until.get(each.model) ?? 0, each.until))
  return [...until].map(([model, until]) => ({ model, until }))
}

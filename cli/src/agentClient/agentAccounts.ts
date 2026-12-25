/**
 * The account each agent of a machine runs on, the limit it stands at and what happened to it, for `harness ps`, `show`, `wait`
 * and `watch` (docs/plans/2026-12-18-account-switch-design.md, "Agents check quota and switch"). That machine's service says it
 * by labels (accounts/events.ts). Its answer is data: each field is checked before it is printed, and nothing else of it is.
 */
import type { AccountEvent, LabelledAgent, LabelledLimit } from '../accounts/events.js'
import { fields } from '../accounts/shared.js'
import type { SwitchBy, SwitchWaits, SwitchWhy } from '../accounts/types.js'
import type { Daemon } from './daemon.js'
import { labelIn, until } from './switch.js'

/** What the verbs say beside today's: one that takes longer is not waited for. */
const ANSWER_MS = 2_000
/** What a person with one account has (accounts/labels.ts `labelOf`). */
const SYSTEM_DEFAULT = 'System default'
/** The last moment a date can have. */
const LAST_MS = 8_640_000_000_000_000
/** What a machine answers while its accounts service can't. */
const DOWN: ReadonlySet<string> = new Set(['SERVICE_UNAVAILABLE', 'SERVICE_FAILED', 'INTERNAL'])
/** As many events as a machine keeps (accounts/store.ts). */
const EVENTS_MAX = 64

type Limit = NonNullable<LabelledAgent['limit']>
type Switching = NonNullable<LabelledAgent['switching']>
/** What the verbs say of an agent in JSON, with the reset as they give every time. */
export interface AgentAccount extends Pick<LabelledAgent, 'account' | 'switching'> { limit?: Timed<Limit> }
export type Timed<T extends LabelledLimit> = Omit<T, 'resetsAt'> & { resetsAt: string | null }
/** `cursor`: the number of the last event there is. `unread`: the machine could not read what the named agents did last, so one with
 *  no limit may stand at one. An older Harness doesn't say that. */
export interface AccountsAnswer { cursor: number; agents: Map<string, LabelledAgent>; events: AccountEvent[]; unread?: true }

/** How the limit of each window is called; a model's by its name, where it has one. */
const LIMITS: Record<Limit['window'], string> = { '5h': '5-hour limit', week: 'weekly limit', model: 'model limit', other: 'usage limit' }
const BY: Record<SwitchBy, true> = { tap: true, agent: true, auto: true }
const WAITS: Record<SwitchWaits, true> = { turn: true, queue: true }
const WHY: Record<SwitchWhy, true> = { draft: true, commands: true, other_copy: true, two_panes: true, signed_out: true, busy: true,
  asks: true, waited: true, disk: true, went_back: true, lab_refused: true, unsure: true, stopped: true, no_room: true, history_apart: true,
  not_ready: true, paused: true, home_unknown: true, login_expired: true }

/** All of [daemon]'s agents, or those named, by their ids. Null where it isn't known: an older Harness, a service that is down, one
 *  that takes too long. It never rejects. */
export async function agentAccounts(daemon: Pick<Daemon, 'request'>, agents: 'all' | string[]): Promise<Map<string, LabelledAgent> | null> {
  return (await accountsAnswer(daemon, { agents }))?.agents ?? null
}

/** The same, with the events after [after], an ask that is held until there is one. */
export async function accountsAnswer(daemon: Pick<Daemon, 'request'>, ask: { agents: 'all' | string[]; after?: number }, ms = ANSWER_MS): Promise<AccountsAnswer | null> {
  const answer = await accountsAsked(daemon, ask, ms)
  return typeof answer === 'string' ? null : answer
}

/** The same, where it matters whether the machine answered at all. `unanswered`: it took longer than [ms], or its line failed, so
 *  nothing is known of the agents, not even that none is at a limit (#5964). `down`: no more is it by a service that is down or
 *  failed, which can be back in seconds (#6241). Null: it answered, and has nothing to say (an older Harness). */
export async function accountsAsked(daemon: Pick<Daemon, 'request'>, ask: { agents: 'all' | string[]; after?: number }, ms: number): Promise<AccountsAnswer | null | 'unanswered' | 'down'> {
  const answer = await daemon.request('accounts_list', { labels: true, ...ask }, ms).catch(() => 'unanswered' as const)
  if (answer === 'unanswered') return answer
  const { labels, cursor, agents, events, unread, error, retryable } = answer
  // One that is off for good is not back in seconds.
  if (typeof error === 'string' && DOWN.has(error)) return retryable === false ? 'unanswered' : 'down'
  if (labels !== true || !Array.isArray(agents) || !isNumber(cursor)) return null
  return {
    cursor, agents: new Map(agents.flatMap((row) => agentIn(row) ?? []).map((agent) => [agent.id, agent])),
    events: Array.isArray(events) ? events.slice(-EVENTS_MAX).flatMap((row) => eventIn(row) ?? []) : [],
    ...(unread === true ? { unread } : {}),
  }
}

/** Where the next switch of that agent would go, as its machine finds it now, and with no account to go to when the first of them
 *  resets, and whether the others are paused. Null: not known. */
export async function nextAccountOf(daemon: Pick<Daemon, 'request'>, engine: string, agentId: string):
  Promise<{ to: string | null; firstReset: number | null; paused?: true } | null> {
  const { labels, next, firstReset, paused } = await daemon.request('accounts_list', { labels: true, next: engine, agentId }, ANSWER_MS).catch(() => ({}) as Record<string, unknown>)
  if (labels !== true) return null
  const { until } = fields(firstReset)
  return { to: labelIn(fields(next).label), firstReset: isTime(until) ? until : null, ...(paused === true ? { paused } : {}) }
}

/** Null for one with anything in it that can't be so. */
function agentIn(row: unknown): LabelledAgent | null {
  const { id, account, limit, switching, lastSwitch } = fields(row)
  const its = limit === undefined ? undefined : standingIn(limit), way = switching === undefined ? undefined : switchingIn(switching)
  const last = lastSwitch === undefined ? undefined : eventIn(lastSwitch)
  if (typeof id !== 'string' || account !== undefined && !isLabelOrNone(account) || its === null || way === null || last === null) return null
  return { id, ...(account === undefined ? {} : { account }), ...(its ? { limit: its } : {}), ...(way ? { switching: way } : {}), ...(last ? { lastSwitch: last } : {}) }
}

/** Null as for an agent. A reason that a newer Harness has is left out. */
function eventIn(row: unknown): AccountEvent | null {
  const { seq, agentId, at, kind, account, limit, from, to, by, why } = fields(row)
  if (!isNumber(seq) || typeof agentId !== 'string' || !isTime(at) || !isLabel(account)) return null
  const its = { seq, agentId, at, account }
  if (kind === 'limit') {
    const stop = limitIn(limit)
    return stop && { ...its, kind, limit: stop }
  }
  if (kind !== 'switched' && kind !== 'not_switched' || !isOneOf(BY, by) || [from, to].some((label) => label !== undefined && !isLabel(label))) return null
  return { ...its, kind, ...(from === undefined ? {} : { from: from as string }), ...(to === undefined ? {} : { to: to as string }), by, ...(isOneOf(WHY, why) ? { why } : {}) }
}

function limitIn(value: unknown): LabelledLimit | null {
  const { window, model, resetsAt } = fields(value)
  if (!isOneOf(LIMITS, window) || model !== undefined && !isLabel(model) || resetsAt !== null && !isTime(resetsAt)) return null
  return { window, ...(model === undefined ? {} : { model }), resetsAt }
}

function standingIn(value: unknown): Limit | null {
  const limit = limitIn(value), { next } = fields(value)
  return limit && isLabelOrNone(next) ? { ...limit, next } : null
}

function switchingIn(value: unknown): Switching | null {
  const { to, by, waits } = fields(value)
  return isLabelOrNone(to) && isOneOf(BY, by) ? { to, by, ...(isOneOf(WAITS, waits) ? { waits } : {}) } : null
}

const isLabel = (value: unknown): value is string => labelIn(value) !== null
const isLabelOrNone = (value: unknown): value is string | null => value === null || isLabel(value)
const isNumber = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0
const isTime = (value: unknown): value is number => isNumber(value) && value > 0 && value <= LAST_MS
const isOneOf = <T extends string>(all: Record<T, unknown>, value: unknown): value is T => typeof value === 'string' && Object.hasOwn(all, value)

/** What is [known] of one agent. A field that isn't is undefined, which JSON leaves out. */
export const accountOf = (known: ReadonlyMap<string, LabelledAgent> | null, agentId: string): AgentAccount => shownOf(known?.get(agentId))
export const shownOf = (its: LabelledAgent | null | undefined): AgentAccount =>
  ({ account: its?.account, limit: its?.limit && timed(its.limit), switching: its?.switching })

export const timed = <T extends LabelledLimit>(limit: T): Timed<T> =>
  ({ ...limit, resetsAt: limit.resetsAt === null ? null : new Date(limit.resetsAt).toISOString() })

/** Whether it runs on an account that only a person with more than one has. */
export const isOnAnother = ({ account }: Pick<LabelledAgent, 'account'>): boolean => typeof account === 'string' && account !== SYSTEM_DEFAULT

/** `show`'s lines. On System default only at a limit with another account to go to: for a person with one account it says what it
 *  always did. */
export function accountLines({ account, limit }: Pick<LabelledAgent, 'account' | 'limit'> = {}, now: number): string[] {
  if (!account || !isOnAnother({ account }) && !limit?.next) return []
  return [`account: ${account}`, ...(limit ? [`limit: ${limitSaid(limit, now)}`] : [])]
}

/** [on]: the account whose limit it is. */
export function limitSaid({ window, model, resetsAt }: LabelledLimit, now: number, on?: string): string {
  const name = `${window === 'model' && model ? `${model} limit` : LIMITS[window]}${on === undefined ? '' : ` on ${on}`}`
  if (resetsAt === null) return name
  return resetsAt > now ? `${name}, resets ${until(resetsAt, now)}` : `${name} has reset, and it has not gone on`
}

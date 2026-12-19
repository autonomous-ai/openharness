/**
 * The account each agent of a machine runs on, and the limit it stands at, for `harness ps` and `harness show`
 * (docs/plans/2026-12-18-account-switch-design.md, "Agents check quota and switch"). That machine's service says it by labels
 * (accounts/events.ts). Its answer is data: each field is checked before it is printed, and nothing else of it is.
 */
import type { LabelledAgent } from '../accounts/events.js'
import { fields } from '../accounts/shared.js'
import type { SwitchBy } from '../accounts/types.js'
import type { Daemon } from './daemon.js'
import { labelIn, until } from './switch.js'

/** What the verbs say beside today's: one that takes longer is not waited for. */
const ANSWER_MS = 2_000
/** What a person with one account has (accounts/labels.ts `labelOf`). */
const SYSTEM_DEFAULT = 'System default'
/** The last moment a date can have. */
const LAST_MS = 8_640_000_000_000_000

type Limit = NonNullable<LabelledAgent['limit']>
type Switching = NonNullable<LabelledAgent['switching']>
/** What `ps` and `show` say of an agent, with the reset as they give every time. */
export interface AgentAccount extends Pick<LabelledAgent, 'account' | 'switching'> { limit?: Omit<Limit, 'resetsAt'> & { resetsAt: string | null } }

/** How the limit of each window is called; a model's by its name, where it has one. */
const LIMITS: Record<Limit['window'], string> = { '5h': '5-hour limit', week: 'weekly limit', model: 'model limit', other: 'usage limit' }
const BY: Record<SwitchBy, true> = { tap: true, agent: true, auto: true }

/** All of [daemon]'s agents, or those named, by their ids, without `lastSwitch`, which neither verb says. Null where it isn't
 *  known: an older Harness, a service that is down, one that takes too long. It never rejects. */
export async function agentAccounts(daemon: Pick<Daemon, 'request'>, agents: 'all' | string[]): Promise<Map<string, LabelledAgent> | null> {
  const answer = await daemon.request('accounts_list', { labels: true, agents }, ANSWER_MS).catch(() => ({}) as Record<string, unknown>)
  if (answer.labels !== true || !Array.isArray(answer.agents)) return null
  return new Map(answer.agents.flatMap((row) => agentIn(row) ?? []).map((agent) => [agent.id, agent]))
}

/** Null for one with anything in it that can't be so. */
function agentIn(row: unknown): LabelledAgent | null {
  const { id, account, limit, switching } = fields(row)
  const its = limit === undefined ? undefined : limitIn(limit), way = switching === undefined ? undefined : switchingIn(switching)
  if (typeof id !== 'string' || account !== undefined && !isLabelOrNone(account) || its === null || way === null) return null
  return { id, ...(account === undefined ? {} : { account }), ...(its ? { limit: its } : {}), ...(way ? { switching: way } : {}) }
}

function limitIn(value: unknown): Limit | null {
  const { window, model, resetsAt, next } = fields(value)
  if (!isOneOf(LIMITS, window) || model !== undefined && !isLabel(model) || !isLabelOrNone(next)) return null
  if (resetsAt !== null && !(Number.isSafeInteger(resetsAt) && (resetsAt as number) > 0 && (resetsAt as number) <= LAST_MS)) return null
  return { window, ...(model === undefined ? {} : { model }), resetsAt: resetsAt as number | null, next }
}

function switchingIn(value: unknown): Switching | null {
  const { to, by } = fields(value)
  return isLabelOrNone(to) && isOneOf(BY, by) ? { to, by } : null
}

const isLabel = (value: unknown): value is string => labelIn(value) !== null
const isLabelOrNone = (value: unknown): value is string | null => value === null || isLabel(value)
const isOneOf = <T extends string>(all: Record<T, unknown>, value: unknown): value is T => typeof value === 'string' && Object.hasOwn(all, value)

/** What is [known] of one agent. A field that isn't is undefined, which JSON leaves out. */
export function accountOf(known: ReadonlyMap<string, LabelledAgent> | null, agentId: string): AgentAccount {
  const its = known?.get(agentId), limit = its?.limit
  return {
    account: its?.account,
    limit: limit && { ...limit, resetsAt: limit.resetsAt === null ? null : new Date(limit.resetsAt).toISOString() },
    switching: its?.switching,
  }
}

/** Whether it runs on an account that only a person with more than one has. */
export const isOnAnother = ({ account }: Pick<LabelledAgent, 'account'>): boolean => typeof account === 'string' && account !== SYSTEM_DEFAULT

/** `show`'s lines. On System default only at a limit with another account to go to: for a person with one account it says what it
 *  always did. */
export function accountLines({ account, limit }: Pick<LabelledAgent, 'account' | 'limit'> = {}, now: number): string[] {
  if (!account || !isOnAnother({ account }) && !limit?.next) return []
  return [`account: ${account}`, ...(limit ? [`limit: ${limitSaid(limit, now)}`] : [])]
}

function limitSaid({ window, model, resetsAt }: Limit, now: number): string {
  const name = window === 'model' && model ? `${model} limit` : LIMITS[window]
  if (resetsAt === null) return name
  return resetsAt > now ? `${name}, resets ${until(resetsAt, now)}` : `${name} has reset, and it has not gone on`
}

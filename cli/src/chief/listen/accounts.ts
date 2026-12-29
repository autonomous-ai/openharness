/**
 * The person's Claude Code and Codex accounts, as `harness accounts` tells of them: each computer's accounts service says how
 * much of each is used, by the name the person gave it and with nothing else of it (accounts/labels.ts `LabelledAccount`).
 * Another computer's answer is data, read field by field.
 */
import { fields, isName } from '../../accounts/shared.js'
import { QUOTA_LIMIT } from '../../cable/quotaStop.js'
import { engineName } from '../../messages/model.js'
import type { ChiefAccount } from '../types.js'

/** An account as one computer has it. */
export type AccountThere = Omit<ChiefAccount, 'machines'>
type Limit = ChiefAccount['limits'][number]

/** What every computer calls the login its engine has of its own (accounts/labels.ts `labelOf`): no one account's name. */
const OWN_LOGIN = 'System default'
/** How far two computers' readings of one week may be apart: it moves by 1 in an hour or so of 27 agents at work. */
const NEAR = 3
/** The last moment a Date holds. */
const TIME_MAX = 8.64e15

const list = (value: unknown): Array<Record<string, unknown>> => (Array.isArray(value) ? value.map(fields) : [])
const iso = (value: unknown): string | undefined => (typeof value === 'number' && value > 0 && value <= TIME_MAX ? new Date(value).toISOString() : undefined)

/** The accounts [reply] tells of that are signed in. Null when it tells of none: a Harness from before names, or one that
 *  could not read them. */
export function accountsIn(reply: Record<string, unknown>, now: number): AccountThere[] | null {
  if (reply.labels !== true || !Array.isArray(reply.engines)) return null
  return list(reply.engines).flatMap(({ engine, accounts }) => (engine !== 'claude' && engine !== 'codex' ? [] : list(accounts).flatMap((its) => {
    const { label, state } = its, at = iso(its.readAt) ?? new Date(now).toISOString()
    if (state !== 'ready' && state !== 'limited' && state !== 'unknown' || typeof label !== 'string' || !isName(label) || label.includes('@')) return []
    const used = (window: Limit['window'], read: unknown): Limit[] => {
      const { usedPercent, resetsAt } = fields(read), resets = iso(resetsAt)
      return typeof usedPercent === 'number' && usedPercent >= 0 ? [{ window, used: Math.min(usedPercent, 100), ...(resets ? { resetsAt: resets } : {}), at }] : []
    }
    const spent = list(its.limitedModels).flatMap(({ model, until }): Limit[] => {
      const resetsAt = iso(until)
      return typeof model === 'string' && QUOTA_LIMIT.test(model) && resetsAt ? [{ window: 'week', model, used: 100, resetsAt, at }] : []
    })
    const atLimit = iso(fields(its.limited).until)
    return [{ name: label, engine: engineName(engine), limits: [...used('session', its.fiveHour), ...used('week', its.week), ...spent], ...(atLimit ? { atLimit } : {}) }]
  })))
}

const newest = ({ limits }: AccountThere): string => limits.reduce((at, limit) => (limit.at > at ? limit.at : at), '')

/** Whether two computers tell of one account: by the name it was given, or by a window that resets at the same second and
 *  is as much used. Four accounts of one person's had resets a full hour, or half a minute, apart. */
function isOne(a: AccountThere, b: AccountThere): boolean {
  if (a.engine !== b.engine) return false
  if (a.name === b.name && a.name !== OWN_LOGIN) return true
  return a.limits.some((mine) => !mine.model && !!mine.resetsAt && b.limits.some((its) => !its.model && its.window === mine.window && its.resetsAt === mine.resetsAt && Math.abs(its.used - mine.used) <= NEAR))
}

/** The accounts of every computer [there] as the person's: each once, as it was last read, without what is over by [now]. */
export function accountsOf(there: ReadonlyArray<{ machine: string; accounts: readonly AccountThere[] }>, now: number): ChiefAccount[] {
  const time = new Date(now).toISOString(), all: ChiefAccount[] = []
  for (const { machine, accounts } of there) {
    for (const { atLimit, ...account } of accounts) {
      const its = { ...account, limits: account.limits.filter(({ resetsAt }) => !resetsAt || resetsAt > time), ...(atLimit && atLimit > time ? { atLimit } : {}) }
      const i = all.findIndex((one) => !one.machines.includes(machine) && isOne(one, its)), same = all[i]
      if (!same) { all.push({ ...its, machines: [machine] }); continue }
      all[i] = { ...(newest(its) > newest(same) ? its : same), name: same.name === OWN_LOGIN ? its.name : same.name, machines: [...same.machines, machine] }
    }
  }
  return all
}

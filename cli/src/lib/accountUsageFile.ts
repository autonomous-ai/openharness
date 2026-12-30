// The two files of a dial's days by account (#6375), read by one set of rules: account-usage.json, which the devices' process
// writes (cable/accountUsage.ts) and the gateway sends (gateway/accountUsage.ts), and account-usage-choice.json, the gateway's own
// word on whether anything is counted. Every field is rebuilt from fixed names and numbers: a damaged or edited file cannot add one.
import { statSync } from 'node:fs'
import {
  ACCOUNT_DIAL_BOARDS, ACCOUNT_DIAL_COUNTS, ACCOUNT_DIAL_FLAGS, ACCOUNT_TURNS_MAX, ACCOUNT_USAGE_DAYS, ACCOUNT_USAGE_DIALS_MAX,
  ACCOUNT_USAGE_FILE_MAX_BYTES, ACCOUNT_USAGE_FILE_VERSION, DIAL_OTHER_APPS, DIAL_USAGE_AGENTS_MAX, DIAL_USAGE_ENGINES, DIAL_USAGE_HOSTS,
  DIAL_USAGE_MAX_COUNT, type AccountDialDay, type AccountUsageDay,
} from './dialUsageContract.js'
import { readState } from './secureState.js'

const DAY_MS = 86_400_000
const CHOICE_MAX_BYTES = 4096
const FLAGS = new Set<string>(ACCOUNT_DIAL_FLAGS)
const COUNTS = new Set<string>(ACCOUNT_DIAL_COUNTS)
const RELEASE = /^\d{1,5}\.\d{1,5}\.\d{1,5}$/

export interface Account { startDay: string; secret: string; days: Record<string, AccountUsageDay> }
export type Accounts = Record<string, Account>
/** `sending`: the gateway's own notes, which the devices pass over: the choice's revision, when the next send is due, and a
 *  short hash of each day as last sent. */
export interface AccountChoice { machineId: string; startDay: string; sending?: { revision: number; at: number; sent: Record<string, string> } }

export const dayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10)
export const isDay = (value: unknown): value is string => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const at = Date.parse(`${value}T00:00:00.000Z`)
  // A 2026-02-31 parses as another day.
  return Number.isFinite(at) && dayOf(at) === value
}
/** Among the last ACCOUNT_USAGE_DAYS, today's included: a later one is another clock's. */
export const recent = (day: string, now: number): boolean => day <= dayOf(now) && day > dayOf(now - ACCOUNT_USAGE_DAYS * DAY_MS)
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const whole = (n: unknown, max: number): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0 && n <= max
export const ceiling = (name: string): number => FLAGS.has(name) ? 1 : DIAL_USAGE_MAX_COUNT
export const oneOf = <T extends string>(names: readonly T[], value: unknown): value is T => (names as readonly unknown[]).includes(value)

/** The entries of an object read back, each kept by [keep] or left out. */
const kept = <T>(value: unknown, keep: (key: string, value: unknown) => T | undefined): Record<string, T> => {
  const out: Record<string, T> = {}
  if (!isObject(value)) return out
  for (const [key, each] of Object.entries(value)) {
    const read = keep(key, each)
    if (read !== undefined) out[key] = read
  }
  return out
}

const readDial = (id: string, value: unknown): AccountDialDay | undefined => {
  if (!/^[0-9a-f]{16}$/.test(id) || !isObject(value) || !oneOf(ACCOUNT_DIAL_BOARDS, value.board)) return undefined
  return {
    board: value.board, firmware: releaseOf(value.firmware), ...(value.earlier === true && { earlier: true as const }),
    counts: kept(value.counts, (name, n) => COUNTS.has(name) && whole(n, ceiling(name)) ? n : undefined),
  }
}

const readDay = (day: string, value: unknown, system: AccountUsageDay['system']): AccountUsageDay | undefined => {
  if (!isObject(value)) return undefined
  const others = kept(value.others, (name, n) => oneOf(DIAL_OTHER_APPS, name) && whole(n, DIAL_USAGE_MAX_COUNT) ? n : undefined)
  return {
    day, system, cli: releaseOf(value.cli), turns: whole(value.turns, ACCOUNT_TURNS_MAX) ? value.turns : 0,
    dials: Object.fromEntries(Object.entries(kept(value.dials, readDial)).slice(0, ACCOUNT_USAGE_DIALS_MAX)),
    agents: kept(value.agents, (engine, hosts) => oneOf(DIAL_USAGE_ENGINES, engine)
      ? kept(hosts, (host, n) => oneOf(DIAL_USAGE_HOSTS, host) && whole(n, DIAL_USAGE_AGENTS_MAX) ? n : undefined) : undefined),
    ...(Object.keys(others).length > 0 && { others }),
  }
}

/** A release as `1.2.3`, or `unknown`: never another text. */
export function releaseOf(value: unknown): string {
  return typeof value === 'string' && RELEASE.test(value) ? value : 'unknown'
}

/** A file's JSON, or why there is none. */
function json(file: string, max: number): { value: unknown } | 'missing' | 'unreadable' | 'dropped' {
  try {
    if (statSync(file).size > max) return 'dropped'
  } catch { /* not there, or not to be looked at: the read says which */ }
  const read = readState(file, 'cache', (text) => text)
  if (read.state !== 'ok') return read.state === 'missing' ? 'missing' : 'unreadable'
  try { return { value: JSON.parse(read.value) } } catch { return 'dropped' }
}

export function readAccounts(file: string, now: number, system: AccountUsageDay['system']): Accounts | 'missing' | 'unreadable' | 'dropped' {
  const read = json(file, ACCOUNT_USAGE_FILE_MAX_BYTES)
  if (typeof read !== 'object') return read
  const { value } = read
  if (!isObject(value) || value.version !== ACCOUNT_USAGE_FILE_VERSION || !isObject(value.accounts)) return 'dropped'
  return kept(value.accounts, (_, account) => {
    if (!isObject(account) || !isDay(account.startDay) || typeof account.secret !== 'string' || !/^[0-9a-f]{64}$/.test(account.secret)) return undefined
    const { startDay, secret } = account
    return { startDay, secret, days: kept(account.days, (day, each) =>
      isDay(day) && recent(day, now) && day >= startDay ? readDay(day, each, system) : undefined) }
  })
}

export function readAccountChoice(file: string): AccountChoice | 'unreadable' | undefined {
  const read = json(file, CHOICE_MAX_BYTES)
  if (typeof read !== 'object') return read === 'unreadable' ? read : undefined
  const { value } = read
  if (!isObject(value) || value.version !== 1 || typeof value.machineId !== 'string' || !value.machineId || !isDay(value.startDay)) return undefined
  const { sending } = value
  return { machineId: value.machineId, startDay: value.startDay,
    ...(isObject(sending) && Number.isSafeInteger(sending.revision) && Number.isSafeInteger(sending.at) && { sending: {
      revision: sending.revision as number, at: sending.at as number,
      sent: kept(sending.sent, (day, hash) => isDay(day) && typeof hash === 'string' ? hash : undefined) } }) }
}

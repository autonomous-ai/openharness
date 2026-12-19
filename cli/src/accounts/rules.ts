/**
 * What stops and usage readings say of the accounts, and which one is next. Pure: the same ones give every computer the
 * same answer, whichever it heard first.
 */
import { modelIs } from './stops.js'
import type { Account, AccountEngine, Cooldown, Identity, Stop, UsageWindow } from './types.js'

/** How long a limit that names no reset is taken to last. */
const NO_RESET_MS = 5 * 60 * 60_000
/** How long a reading shows room: an account may be used elsewhere meanwhile. */
const ROOM_MS = 60 * 60_000

type WindowName = Pick<UsageWindow, 'window' | 'model'>
const named = ({ window, model }: WindowName): WindowName => ({ window, ...(model === undefined ? {} : { model }) })
/** When a limit with that reset, met or read [at], ends. */
export const untilOf = ({ resetsAt, at }: Pick<UsageWindow, 'resetsAt' | 'at'>): number => resetsAt ?? at + NO_RESET_MS

/** The limits a reading of the account [key] shows, and the windows it shows room in, with when it did. A spent window
 *  whose reset has passed says neither: nothing has been read since. */
export function fromReading(engine: AccountEngine, key: string, windows: readonly UsageWindow[], now: number):
  { cool: Cooldown[]; room: (WindowName & { at: number })[] } {
  const cool: Cooldown[] = [], room: (WindowName & { at: number })[] = []
  for (const read of windows) {
    if (read.usedPercent < 100) { room.push({ ...named(read), at: read.at }); continue }
    const until = untilOf(read)
    if (until > now) cool.push({ engine, key, ...named(read), until, hitAt: read.at })
  }
  return { cool, room }
}

/** Of several computers' readings of one account, each window's newest. Two of the same moment: the fuller, then the later
 *  reset, so that all of them show the same one. */
export function newest(readings: readonly (readonly UsageWindow[])[]): UsageWindow[] {
  const byWindow = new Map<string, UsageWindow>()
  for (const read of readings.flat()) {
    const name = JSON.stringify([read.window, read.model]), other = byWindow.get(name)
    if (!other || later(read, other)) byWindow.set(name, read)
  }
  return [...byWindow.values()].sort(inOrder)
}

const later = (a: UsageWindow, b: UsageWindow): boolean =>
  (a.at - b.at || a.usedPercent - b.usedPercent || (a.resetsAt ?? 0) - (b.resetsAt ?? 0)) > 0
const order = ({ window }: WindowName): number => ['five_hour', 'seven_day', 'model'].indexOf(window)
const inOrder = (a: WindowName, b: WindowName): number =>
  order(a) - order(b) || (a.model ?? '').localeCompare(b.model ?? '', 'en')

/** The limit [stop] shows of the account [key]. */
export function cooldownOf(stop: Stop, key: string): Cooldown {
  const { engine, window, model, at } = stop
  return { engine, key, window, ...(model === null ? {} : { model }), until: untilOf(stop), hitAt: at }
}

/** Whether [stop] is one to answer: it came after the person last picked an account for its agent, nobody has answered it, and its reset
 *  is ahead. */
export const counts = (stop: Stop, { pickedAt, handled, now }: { pickedAt: number; handled: boolean; now: number }): boolean =>
  !handled && stop.at > pickedAt && untilOf(stop) > now

/** The limit that keeps an agent on [model] off the account [key], the last of them to end. [model] null: not known, so no
 *  model's week does. */
export function blocked(key: string, model: string | null, cooldowns: readonly Cooldown[], now: number): Cooldown | null {
  return cooldowns.filter((each) => each.key === key && each.ended === undefined && each.until > now && concerns(each, model))
    .sort((a, b) => b.until - a.until || inOrder(b, a))[0] ?? null
}

/** The account's own windows concern every agent, a model's week only those on it: a limit says `Opus`, an agent its
 *  model's id. */
const concerns = (name: WindowName, model: string | null): boolean =>
  name.window !== 'model' || (model !== null && modelIs(name.model ?? '', model))

/** An account folder, who is signed in there now, and that account's newest reading. `windows` null: none. */
export type Candidate = { account: Account; identity: Identity; windows: readonly UsageWindow[] | null }

/** Where an agent on [from] goes: the first of [candidates], in the person's order, that is signed in, at no limit and
 *  another account, those whose reading shows room before the rest. None: `firstReset` is the first of those signed in to
 *  come back from its limit, [from]'s own among them. `key` null: no account is left out. */
export function nextAccount(
  from: { key: string | null; model: string | null }, candidates: readonly Candidate[], cooldowns: readonly Cooldown[], now: number,
): { to: Account } | { to: null; firstReset: { account: Account; until: number } | null } {
  const free: Candidate[] = []
  let firstReset: { account: Account; until: number } | null = null
  for (const candidate of candidates) {
    const { account, identity, windows } = candidate
    if (identity.state !== 'in') continue
    const { cool } = fromReading(account.engine, identity.key, windows ?? [], now)
    const limit = blocked(identity.key, from.model, [...cooldowns, ...cool], now)
    if (!limit) {
      if (identity.key !== from.key) free.push(candidate)
    } else if (!firstReset || limit.until < firstReset.until) firstReset = { account, until: limit.until }
  }
  const next = free.find(({ windows }) => showsRoom(windows ?? [], from.model, now)) ?? free[0]
  return next ? { to: next.account } : { to: null, firstReset }
}

/** Of an account at no limit: whether each window its reading has was read lately, or has reset since. One the reading
 *  leaves out is one the account doesn't have. */
export function showsRoom(windows: readonly UsageWindow[], model: string | null, now: number): boolean {
  const its = windows.filter((each) => concerns(each, model))
  return its.length > 0 && its.every(({ at, resetsAt }) => now - at <= ROOM_MS || (resetsAt !== null && resetsAt <= now))
}

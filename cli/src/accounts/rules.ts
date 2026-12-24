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
/** As much used of a window, or more, and the account is no next one: what is left is too little to carry on with. */
const ALMOST_SPENT = 99
/** Weeks that reset less than this after the soonest one are as soon, and the person's order goes between them. */
const SAME_HOUR_MS = 60 * 60_000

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

/** Where an agent on [from] goes: of [candidates] signed in, at no limit, not [paused], with more than 1% left of each window
 *  that concerns it and another account, the one whose week resets soonest, as what is left of a week is lost at its reset
 *  (Ken, 22 Dec, #5904). Of those whose weeks reset within the hour after the soonest, and after them of those with no reset
 *  of the week ahead known, the first after [from]'s own, going round the person's order. A candidate is its signed-in key,
 *  else whose the folder was; of two folders with one key the first is [from]'s place. None: `firstReset` is the first of
 *  those signed in and not paused to come back from its limit, or to have more than 1% back, [from]'s own among them, paused
 *  or not; `paused` that a paused one at no limit was left out. `key` null: no account is left out by its key, and the walk starts at the top. [from]'s own account, `on`, is
 *  never where it goes, by its place as well as its key: with no key of its own, it may read signed in by now (#6005). */
export function nextAccount(
  from: { key: string | null; model: string | null; on?: string }, candidates: readonly Candidate[], cooldowns: readonly Cooldown[], now: number,
  paused: ReadonlySet<string>,
): { to: Account } | { to: null; firstReset: { account: Account; until: number } | null; paused?: true } {
  const keyOf = ({ account, identity }: Candidate): string | null => identity.state === 'in' ? identity.key : account.key
  // From [from]'s own place, which is never taken: of two that reset together, its own is named.
  const start = from.key === null ? 0 : Math.max(candidates.findIndex((each) => keyOf(each) === from.key), 0)
  let firstReset: { account: Account; until: number } | null = null, noted = false
  const left: { account: Account; week: number }[] = []
  for (const { account, identity, windows } of [...candidates.slice(start), ...candidates.slice(0, start)]) {
    if (identity.state !== 'in') continue
    const read = windows ?? [], { cool } = fromReading(account.engine, identity.key, read, now)
    const limit = blocked(identity.key, from.model, [...cooldowns, ...cool], now)
    const isFrom = identity.key === from.key || account.id === from.on
    if (paused.has(identity.key) && !isFrom) noted ||= !limit
    else if (limit) firstReset = sooner(firstReset, account, limit.until)
    else if (!isFrom) {
      const back = backAt(read, from.model, now)
      if (back === null) left.push({ account, week: weekEnds(read, now) })
      // Down to its last 1%, it is back once that resets: the row looks again then, not only at a limit's reset (#5904).
      else firstReset = sooner(firstReset, account, back)
    }
  }
  // With no week's reset known, the soonest is Infinity, and each is as soon.
  const soonest = Math.min(...left.map(({ week }) => week))
  const to = left.find(({ week }) => week === soonest || week < soonest + SAME_HOUR_MS)
  return to ? { to: to.account } : { to: null, firstReset, ...(noted ? { paused: true as const } : {}) }
}

const sooner = (first: { account: Account; until: number } | null, account: Account, until: number): { account: Account; until: number } =>
  first && first.until <= until ? first : { account, until }

/** When more than 1% is left again of each window of [windows] that concerns an agent on [model]: the last reset of those
 *  down to their last 1%. Null: there is now. One whose reset has passed is full again. */
function backAt(windows: readonly UsageWindow[], model: string | null, now: number): number | null {
  const ends = windows.filter((read) => concerns(read, model) && !(read.usedPercent < ALMOST_SPENT)).map(untilOf).filter((until) => until > now)
  return ends.length ? Math.max(...ends) : null
}

/** When the week of a reading resets. Infinity: no reset ahead is known. */
function weekEnds(windows: readonly UsageWindow[], now: number): number {
  const resetsAt = windows.find(({ window }) => window === 'seven_day')?.resetsAt ?? null
  return resetsAt !== null && resetsAt > now ? resetsAt : Infinity
}

/** Of an account at no limit: whether each window its reading has was read lately, or has reset since. One the reading
 *  leaves out is one the account doesn't have, and a model's week is no agent's in particular, so it says nothing. */
export function showsRoom(windows: readonly UsageWindow[], now: number): boolean {
  const its = windows.filter((each) => concerns(each, null))
  return its.length > 0 && its.every(({ at, resetsAt }) => now - at <= ROOM_MS || (resetsAt !== null && resetsAt <= now))
}

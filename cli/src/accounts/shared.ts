/**
 * An account's name, place in the order, number and Pause, the same on every linked computer. Each computer keeps its
 * own copy and tells the others of a change; the rules here give them all the same end, whatever order they hear each
 * other in.
 */
import type { AccountEngine, SharedAccount } from './types.js'

/** Characters in a name, which is trimmed and has no control character. */
export const NAME_MAX = 64
/** Accounts an engine that keep their name, place, number and Pause. */
export const SHARED_MAX = 64

/** How far ahead another computer's clock may be, as for a cooldown. */
export const AHEAD_MAX_MS = 31 * 24 * 60 * 60_000
/** `accountKey`'s form (lib/quotaReports.ts). */
export const KEY = /^[0-9a-f]{16}$/

interface Said<T> { value: T; at: number }

/**
 * Two computers that merge the same two records get the same one, whoever heard whom. Each part goes by itself, so a
 * name given here and a drag made there both stay.
 */
export function merged(mine: SharedAccount | undefined, heard: SharedAccount): SharedAccount {
  if (!mine) return heard
  const name = mine.name && heard.name ? later(mine.name, heard.name) : mine.name ?? heard.name
  // One side alone: an older computer drops the field it doesn't know as it sends its record, which takes no Pause off.
  const paused = mine.paused && heard.paused ? laterPause(mine.paused, heard.paused) : mine.paused ?? heard.paused
  const { engine, key } = mine
  return {
    engine, key, ...(name ? { name } : {}),
    place: later(mine.place, heard.place),
    // The first it was given, so that a number once shown stays.
    number: heard.number.at === mine.number.at ? smaller(mine.number, heard.number)
      : heard.number.at < mine.number.at ? heard.number : mine.number,
    ...(paused ? { paused } : {}),
  }
}

const later = <T extends string | number | null>(a: Said<T>, b: Said<T>): Said<T> =>
  a.at === b.at ? smaller(a, b) : a.at > b.at ? a : b

/** Said at the same moment, a Pause beats a Resume: every computer picks the same, and the account stays out of
 *  "next". */
const laterPause = (a: Said<boolean>, b: Said<boolean>): Said<boolean> =>
  a.at === b.at ? (b.value ? b : a) : a.at > b.at ? a : b

/** Of two said at the same moment: null before any value, else the smaller, so every computer picks the same. */
const smaller = <T extends string | number | null>(a: Said<T>, b: Said<T>): Said<T> =>
  a.value === null ? a : b.value === null ? b : b.value < a.value ? b : a

/** The order accounts stand in. Two with one place stand by their key, the same on every computer. */
export function byPlace(a: SharedAccount, b: SharedAccount): number {
  return a.place.value - b.place.value || byKey(a, b)
}

const byKey = (a: SharedAccount, b: SharedAccount) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0

/**
 * A drag: the places [keys] hold now, dealt out again in their new order. The records it changed; no other moves, so an
 * account that the computer of the drag doesn't list keeps its place between them.
 */
export function dealt(records: readonly SharedAccount[], keys: readonly string[], now: number): SharedAccount[] {
  const byItsKey = new Map(records.map((record) => [record.key, record]))
  const moved = [...new Set(keys)].flatMap((key) => byItsKey.get(key) ?? [])
  const places = distinct(moved.map((record) => record.place.value), records.map((record) => record.place.value))
  return moved.flatMap((record, i) => places[i] === record.place.value ? []
    : [{ ...record, place: { value: places[i], at: changeAt(now, record.place.at) } }])
}

/**
 * [places] from first to last, no two equal: two drags made apart can leave one place to two accounts, and dealing it
 * to both would leave their order to their keys. Equal ones are spread out before the next place of [held], so that they
 * pass no other account.
 */
function distinct(places: readonly number[], held: readonly number[]): number[] {
  const sorted = [...places].sort((a, b) => a - b)
  return sorted.map((place, i) => {
    const first = sorted.indexOf(place), equal = sorted.lastIndexOf(place) - first + 1
    const next = Math.min(place + 1, ...held.filter((other) => other > place))
    return place + (next - place) * (i - first) / equal
  })
}

/**
 * The number each account shows, by key. In the order they were given, each shows its own when no earlier one has it.
 * Two computers apart can give one number twice: the later then shows the smallest that nobody was given, so
 * that whoever was given a number first keeps it.
 */
export function numbersOf(records: readonly SharedAccount[]): Map<string, number> {
  const shown = new Map<string, number>()
  const ofEngine = (engine: AccountEngine, number: number) => `${engine} ${number}`
  const given = new Set(records.map((record) => ofEngine(record.engine, record.number.value)))
  const taken = new Set<string>()
  for (const { engine, key, number } of [...records].sort((a, b) => a.number.at - b.number.at || byKey(a, b))) {
    let value = number.value
    if (taken.has(ofEngine(engine, value))) {
      value = 1
      while (given.has(ofEngine(engine, value)) || taken.has(ofEngine(engine, value))) value++
    }
    taken.add(ofEngine(engine, value))
    shown.set(key, value)
  }
  return shown
}

/**
 * The time of a change made here: now, or one past the change it takes the place of. So a change made after another was
 * heard wins on every computer, though this one's clock is behind.
 */
export function changeAt(now: number, last: number | undefined): number {
  return last === undefined ? now : Math.max(now, last + 1)
}

/** What another computer sent, checked: a record out of its bounds is dropped and the others stay. */
export function sharedFrom(value: unknown, now: number): SharedAccount[] {
  if (!Array.isArray(value)) return []
  const read: Record<AccountEngine, number> = { claude: 0, codex: 0 }
  return value.flatMap((entry) => {
    const record = sharedAccount(entry, now + AHEAD_MAX_MS)
    return record && ++read[record.engine] <= SHARED_MAX ? [record] : []
  })
}

/** [entry] with its own fields alone, or null. [latest]: the last moment a computer may speak of. */
function sharedAccount(entry: unknown, latest: number): SharedAccount | null {
  const { engine, key, name, place, number, paused } = fields(entry)
  if (engine !== 'claude' && engine !== 'codex') return null
  if (typeof key !== 'string' || !KEY.test(key)) return null
  const named = name === undefined ? undefined : said(name, latest, isName)
  // A place is the time an account was added, or lies between two such.
  const placed = said(place, latest, (v): v is number => typeof v === 'number' && v >= 0 && v <= latest)
  const numbered = said(number, latest, (v): v is number => Number.isSafeInteger(v) && (v as number) >= 1)
  if (named === null || !placed || !numbered) return null
  // One out of its bounds is dropped alone, as if none had been heard: a Pause here stays (merged), and the record
  // still counts.
  const held = said(paused, latest, (v): v is boolean => typeof v === 'boolean')
  return {
    engine, key, ...(named ? { name: named } : {}), place: placed, number: numbered, ...(held ? { paused: held } : {}),
  }
}

function said<T>(entry: unknown, latest: number, is: (value: unknown) => value is T): Said<T> | null {
  const { value, at } = fields(entry)
  return is(value) && Number.isSafeInteger(at) && (at as number) >= 0 && (at as number) <= latest
    ? { value, at: at as number } : null
}

/** Whether a name is one every computer keeps: what is typed here is checked by it too. */
export const isName = (value: unknown): value is string | null => value === null
  || typeof value === 'string' && value !== '' && value === value.trim() && [...value].length <= NAME_MAX && !/\p{Cc}/u.test(value)

/** What a person calls an account of theirs: its name, or the number it was given, or the engine's own login. */
export const nameOf = (its: { name: string | null; number: number | null } | null | undefined): string | null =>
  its ? its.name ?? (its.number === null ? 'System default' : `Account ${its.number}`) : null

/**
 * Whether an agent of [engine] is switched by its account's label, or offered to be. Not Codex yet: nobody has seen a real one go
 * on with a conversation from another account's folder. The Desktop and the phone offer none either (`switchesAgents`,
 * desktop/lib/accounts/accounts_models.dart). Once it is seen, this goes, and all that asks it.
 */
export const switchesAgents = (engine: string | undefined): boolean => engine !== 'codex'

export const fields = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? value as Record<string, unknown> : {}

import { localOffsetMin } from './dialClock.js'

/**
 * Whether an agent's last words are a stop on its account's quota, and the dial's line for it (#5343).
 *
 * Pure: no daemon state, no clock of its own, no import but the dial's offset. The devices read a Codex pane's
 * failed-turn card with it, the harness-device plugin's hook reads Claude Code's last message with it, and #5326's
 * menu card imports it as it is, so all three agree on what a quota stop is.
 *
 * A text is a stop only when it starts with the quota sentence and is at most `QUOTA_TEXT_MAX` long: an agent's answer
 * that quotes the sentence (one working on this very feature) is not one. Both apostrophes are read, as Codex writes
 * `You’ve` (codex-rs protocol/src/error.rs) and Claude Code `You've`. The fixtures, with their sources, are in
 * `__fixtures__/quotaStops.ts`.
 */

/** session and weekly are Claude Code's plan windows; usage Codex's plain limit; model one model's own limit; spend
 *  Codex's spend cap; monthly a Claude spend limit that says "monthly", spend-limit one that names no month. */
export type QuotaKind = 'session' | 'weekly' | 'model' | 'usage' | 'credits' | 'spend' | 'monthly' | 'spend-limit' | 'team'
/** `limit` is the model's name, on `model` alone; `resets` an epoch in ms, never text. */
export interface QuotaStop { kind: QuotaKind; limit?: string; resets?: number }
/** What the hook sends the devices' listener: the stop alone, never the agent's text. */
export interface QuotaReport extends QuotaStop { type: 'quota'; engine: 'claude'; sessionId: string }

export const QUOTA_TEXT_MAX = 400
/** A model's name the dial may show: Codex's come from the server, so anything else makes the stop a plain one. */
export const QUOTA_LIMIT = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,31}$/

type Offset = (atMs: number) => number

const MINUTE = 60_000
const DAY = 86_400_000
/** No window is longer than a month: a later reset is a misread. */
const AHEAD_MAX = 31 * DAY
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

const AP = `['’]`
/** Claude's model families, as Claude Code 2.1.346's own matcher of its usage-credits texts names them. A bare
 *  `<name> limit reached` is also the context window's and the wrap-up line's, so only these names make it a stop. */
const FAMILY = '(?:Fable|Haiku|Mythos|Opus|Sonnet)(?: \\d+(?:\\.\\d+)*)?'
const CLAUDE_FAMILY = new RegExp(`^${FAMILY}$`)

const CODEX_USAGE = new RegExp(`^You${AP}ve hit your usage limit(?: for (.{1,64}?))?\\.(?:\\s|$)`)
const CODEX_TRY_AT = /\btry again at ([^.]*?\d{1,2}:\d{2} ?[AP]M)/i
const CODEX_CREDITS = /^Your workspace is out of credits\./
const CODEX_SPEND = /^You hit your spend cap\b/
const CLAUDE_TEAM = new RegExp(`^You${AP}ve hit your team${AP}s shared budget\\b`)
// Usage-based billing says `usage limit` where a plan says `spend limit`. The dial says "monthly" only when the text
// does, so an org's, a channel's or a member's limit that names no month is a spend limit.
const CLAUDE_MONTHLY = new RegExp(`^You${AP}ve hit your (?:(?:org|channel)${AP}s |individual )?monthly (?:spend|usage) limit\\b`)
const CLAUDE_SPEND_LIMIT = new RegExp(`^You${AP}ve hit your (?:(?:org|channel)${AP}s|individual) (?:spend|usage) limit\\b`)
const CLAUDE_HIT = new RegExp(`^You${AP}ve hit your (?:([^·\\n]{1,40}?) )?limit(?=\\s*·|\\.|$)`)
const CLAUDE_MODEL = new RegExp(`^(${FAMILY}) limit reached(?=\\s*·|\\.|$)`)
const CLAUDE_CREDITS = new RegExp(`^(?:You${AP}re out of usage credits\\b|(?:Claude stopped here because )?${FAMILY} (?:now )?requires usage credits\\b|${FAMILY} now uses usage credits · the prompt to confirm went unanswered\\b)`)

// The two endings are Claude Code 2.1.351's own words after a time. Any other words stay in it, and it is not read.
const CLAUDE_RESETS = /^(?:your [^·]{1,40}? limit )?resets (.+?)(?:\. Switch to another model\b.*| \(error type [^)]*\)|\.)?$/
const CLAUDE_WHEN = /^(?:(Mon|Tue|Wed|Thu|Fri|Sat|Sun) |(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{1,2})(?:, (\d{4}))?(?: at |, ))?(\d{1,2})(?::(\d{2}))?(am|pm)(?: \(([^)]{1,64})\))?$/i
const CODEX_WHEN = /^(?:(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{1,2})(?:st|nd|rd|th)?, (\d{4}) )?(\d{1,2}):(\d{2}) ?(AM|PM)$/i

export function quotaStop(text: string, now: number, offsetMin: Offset = localOffsetMin): QuotaStop | null {
  const said = text.trim()
  if (said.length > QUOTA_TEXT_MAX) return null
  const codex = CODEX_USAGE.exec(said)
  if (codex) {
    const name = codex[1]
    const when = CODEX_TRY_AT.exec(said)?.[1]
    const resets = when === undefined ? undefined : codexResets(when, now, offsetMin)
    return withResets(name !== undefined && QUOTA_LIMIT.test(name) ? { kind: 'model', limit: name } : { kind: 'usage' }, resets)
  }
  if (CODEX_CREDITS.test(said) || CLAUDE_CREDITS.test(said)) return { kind: 'credits' }
  if (CODEX_SPEND.test(said)) return { kind: 'spend' }
  const claude = claudeStop(said)
  if (!claude) return null
  return withResets(claude.stop, claudeResets(said.slice(claude.length), now, offsetMin))
}

/** The Claude Code sentence the text starts with, and how long it is: the reset is read after it. */
function claudeStop(said: string): { stop: QuotaStop; length: number } | null {
  const team = CLAUDE_TEAM.exec(said)
  if (team) return { stop: { kind: 'team' }, length: team[0].length }
  const monthly = CLAUDE_MONTHLY.exec(said)
  if (monthly) return { stop: { kind: 'monthly' }, length: monthly[0].length }
  const spendLimit = CLAUDE_SPEND_LIMIT.exec(said)
  if (spendLimit) return { stop: { kind: 'spend-limit' }, length: spendLimit[0].length }
  const model = CLAUDE_MODEL.exec(said)
  if (model) return { stop: { kind: 'model', limit: model[1] }, length: model[0].length }
  const hit = CLAUDE_HIT.exec(said)
  if (!hit) return null
  const stop = claudeNamed(hit[1])
  return stop && { stop, length: hit[0].length }
}

/** A model's limit only for one of Claude's families, as `<Model> limit reached`. Any other name is no stop: fast
 *  mode's limit falls back to standard speed and the agent goes on (docs/en/fast-mode), and a name Claude Code is not
 *  known to write may be no quota at all. */
function claudeNamed(name: string | undefined): QuotaStop | null {
  if (name !== undefined && CLAUDE_FAMILY.test(name)) return { kind: 'model', limit: name }
  switch (name?.toLowerCase()) {
    case undefined: case 'usage': return { kind: 'usage' }
    case 'session': case '5-hour': return { kind: 'session' }
    case 'weekly': return { kind: 'weekly' }
    case 'monthly': return { kind: 'monthly' }
    case 'spend': return { kind: 'spend-limit' }
    default: return null
  }
}

function withResets(stop: QuotaStop, resets: number | undefined): QuotaStop {
  return resets === undefined ? stop : { ...stop, resets }
}

/** Claude Code's `· resets 3:45pm`, `· resets Mon 12:00am`, `· resets Dec 17 at 3:50pm (UTC)` as on macOS or
 *  `· resets Dec 23, 2:55am (UTC)` as on Linux, `· resets Jan 2, 2027 at 2:55am (UTC)` for one in the next year, or after
 *  a spend limit `· your session limit resets 3:45pm`, each in the zone it names, else the computer's. */
function claudeResets(tail: string, now: number, offsetMin: Offset): number | undefined {
  for (const part of tail.split('·')) {
    const when = CLAUDE_RESETS.exec(part.trim())?.[1]
    if (when === undefined) continue
    const m = CLAUDE_WHEN.exec(when)
    if (!m) return undefined
    const zone = m[8]
    const offset = zone === undefined ? offsetMin : zoneOffset(zone)
    const hour = hour24(m[5], m[7])
    const minute = Number(m[6] ?? '0')
    if (!offset || hour === null || minute > 59) return undefined
    const today = dayOf(now, offset)
    let at: number | null
    if (m[1] !== undefined) {
      const ahead = (WEEKDAYS.indexOf(cap(m[1])) - today.weekday + 7) % 7
      at = wallTime(today.year, today.month, today.day + ahead, hour, minute, offset)
      if (at < now - MINUTE) at = wallTime(today.year, today.month, today.day + ahead + 7, hour, minute, offset)
    } else if (m[2] !== undefined) {
      // With no year written, a date this year's has passed is next year's, as a weekly reset from the year's last week.
      const month = MONTHS.indexOf(cap(m[2]))
      const date = (year: number): number | null => dateTime(year, month, Number(m[3]), hour, minute, offset)
      at = date(m[4] === undefined ? today.year : Number(m[4]))
      if (m[4] === undefined && at !== null && at < now - MINUTE) at = date(today.year + 1)
    } else {
      at = wallTime(today.year, today.month, today.day, hour, minute, offset)
      if (at < now - MINUTE) at = wallTime(today.year, today.month, today.day + 1, hour, minute, offset)
    }
    return trusted(at, now)
  }
  return undefined
}

/** Codex's `try again at 1:36 PM` (today: Codex prints a time alone only for today) or `at Dec 4th, 2026 11:31 AM`,
 *  in the computer's zone, as Codex formats it in its own local zone. */
function codexResets(when: string, now: number, offsetMin: Offset): number | undefined {
  const m = CODEX_WHEN.exec(when)
  const hour = m && hour24(m[4], m[6])
  if (!m || hour === null || Number(m[5]) > 59) return undefined
  const today = dayOf(now, offsetMin)
  const at = m[1] === undefined
    ? wallTime(today.year, today.month, today.day, hour, Number(m[5]), offsetMin)
    : dateTime(Number(m[3]), MONTHS.indexOf(cap(m[1])), Number(m[2]), hour, Number(m[5]), offsetMin)
  return trusted(at, now)
}

/** A reset more than a minute gone or more than a month ahead is a misread, and the dial shows none. */
function trusted(at: number | null, now: number): number | undefined {
  return at !== null && at >= now - MINUTE && at <= now + AHEAD_MAX ? at : undefined
}

function hour24(hour: string, half: string): number | null {
  const h = Number(hour)
  if (h < 1 || h > 12) return null
  return (h % 12) + (half.toLowerCase() === 'pm' ? 12 : 0)
}

function cap(word: string): string {
  return word[0]!.toUpperCase() + word.slice(1).toLowerCase()
}

/** A zone's offset at a moment, from Intl; null for a zone Intl does not know. */
function zoneOffset(zone: string): Offset | null {
  let format: Intl.DateTimeFormat
  try {
    format = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longOffset' })
  } catch {
    return null
  }
  return (atMs) => {
    // `12/14/2026, GMT+01:00`, or `GMT` alone at UTC.
    const m = /GMT([+-])(\d{2}):(\d{2})/.exec(format.format(atMs))
    return m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 0
  }
}

function dayOf(now: number, offset: Offset): { year: number; month: number; day: number; weekday: number } {
  const local = new Date(now + offset(now) * MINUTE)
  return { year: local.getUTCFullYear(), month: local.getUTCMonth(), day: local.getUTCDate(), weekday: local.getUTCDay() }
}

/** A wall time in a zone as an epoch. Two passes of the offset, at the guess and then at the result, so a time on the
 *  far side of a daylight-saving change gets that side's offset. Date.UTC carries a day past the month's end. */
function wallTime(year: number, month: number, day: number, hour: number, minute: number, offset: Offset): number {
  const wall = Date.UTC(year, month, day, hour, minute)
  return wall - offset(wall - offset(wall) * MINUTE) * MINUTE
}

/** A date as written, which must exist: `Feb 30` is a misread, not Mar 2. */
function dateTime(year: number, month: number, day: number, hour: number, minute: number, offset: Offset): number | null {
  return new Date(Date.UTC(year, month, day)).getUTCDate() === day ? wallTime(year, month, day, hour, minute, offset) : null
}

const LINES: Record<Exclude<QuotaKind, 'model'>, string> = {
  session: 'Usage limit reached',
  weekly: 'Usage limit reached',
  usage: 'Usage limit reached',
  credits: 'Out of credits',
  spend: 'Spend cap reached',
  monthly: 'Monthly limit reached',
  'spend-limit': 'Spend limit reached',
  team: 'Team budget reached',
}

/** The dial's line: English, as every dial line, the time in the computer's own offset and hour cycle, as the dial's
 *  clock frame (`dialClock.ts`). Credits are bought, not waited for, so their line never names a reset. */
export function quotaLine(stop: QuotaStop, now: number, clock: { h24: boolean; offsetMin(atMs: number): number }): string {
  const head = stop.kind === 'model' ? `${stop.limit ?? 'Usage'} limit reached` : LINES[stop.kind]
  if (stop.resets === undefined || stop.kind === 'credits') return head
  return `${head} · Resets ${resetWhen(stop.resets, now, clock)}`
}

/** The time alone within a day, the weekday and time within a week, else the month, day and time. #5326's menu card names
 *  its wait row's time with it, so the row and the quota line say one time alike. */
export function resetWhen(resets: number, now: number, clock: { h24: boolean; offsetMin(atMs: number): number }): string {
  const local = new Date(resets + clock.offsetMin(resets) * MINUTE)
  const hour = local.getUTCHours()
  const minute = String(local.getUTCMinutes()).padStart(2, '0')
  const time = clock.h24 ? `${String(hour).padStart(2, '0')}:${minute}` : `${hour % 12 || 12}:${minute} ${hour < 12 ? 'am' : 'pm'}`
  const ahead = resets - now
  if (ahead < DAY) return time
  if (ahead < 7 * DAY) return `${WEEKDAYS[local.getUTCDay()]} ${time}`
  return `${MONTHS[local.getUTCMonth()]} ${local.getUTCDate()} ${time}`
}

/** A time a row says: its moment, and the words it is said in. */
export interface SaidTime { at: number; said: string }
/** Those moments as [resetWhen] says them now. */
export const timesSaid = (moments: ReadonlyArray<number | undefined>, now: number, clock: Parameters<typeof resetWhen>[2]): SaidTime[] =>
  moments.flatMap((at) => at === undefined ? [] : [{ at, said: resetWhen(at, now, clock) }])
/** How much longer one moment can read in another computer's clock: `Dec 9 03:45`, `Dec 10 12:45 pm`. */
export const SAID_GROWS = 4
/** [text] from another computer with each of its [times] in this one's clock (#5661). */
export function inClock(text: string, times: readonly SaidTime[], now: number, clock: Parameters<typeof resetWhen>[2]): string {
  if (times.length === 0) return text
  const here = new Map(times.map(({ at, said }) => [said, resetWhen(at, now, clock)]))
  const any = [...here.keys()].sort((a, b) => b.length - a.length).map((said) => said.replace(/[^\w\s]/g, '\\$&')).join('|')
  return text.replace(new RegExp(`(?<![\\w:])(?:${any})(?![\\w:])`, 'g'), (said) => here.get(said)!)
}

const KINDS: ReadonlySet<string> = new Set<QuotaKind>(['session', 'weekly', 'model', 'usage', 'credits', 'spend', 'monthly', 'spend-limit', 'team'])

/** The listener's check: kind known; limit only on 'model' and matching QUOTA_LIMIT; resets a safe integer; no other key. */
export function isQuotaStop(value: unknown): value is QuotaStop {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const { kind, limit, resets, ...rest } = value as Record<string, unknown>
  if (Object.keys(rest).length > 0 || typeof kind !== 'string' || !KINDS.has(kind)) return false
  if (kind === 'model' ? typeof limit !== 'string' || !QUOTA_LIMIT.test(limit) : limit !== undefined) return false
  return resets === undefined || Number.isSafeInteger(resets)
}

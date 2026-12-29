// The dial's day, as the devices count it into their own file (cable/dialUsageFile.ts), merged into the gateway's
// signed-in report: what the file holds over what was already sent, and at each day's close what only the gateway
// knows (outside the app, returns, the period flags, the waits). docs/plans/2026-11-23-dial-usage-counts-design.md.
import { statSync } from 'node:fs'
import { DIAL_DEVICE_METRICS, DIAL_FILE_METRICS, DIAL_FLAG_METRICS, DIAL_GAP_KINDS, DIAL_GAPS, DIAL_USAGE_FILE_MAX_BYTES,
  DIAL_USAGE_FILE_VERSION, DIAL_USAGE_MAX_COUNT, DIAL_WAIT_BUCKETS, DIAL_WAIT_RAW_METRICS, type DialFileMetric,
  type DialUsageMetric } from '../lib/dialUsageContract.js'
import { jsonObject, readState } from '../lib/secureState.js'

type DialCounts = Partial<Record<DialFileMetric, number>>
type GapDays = Partial<Record<typeof DIAL_GAP_KINDS[number], string>>
export interface DialFileRead { series: number; days: Record<string, DialCounts> }
/** `same`: the file's stamp is the last read's, so it was not read again: that read still holds. */
export type DialRead = { state: 'ok'; file: DialFileRead } | { state: 'none' } | { state: 'bad' } | { state: 'same' }
export interface DialStamp { mtimeMs: number; size: number }
/**
 * What the gateway has taken from the devices' file. `sent`: each open day's values as last taken (flags kept across
 * a new series). `earlierWaits`: each open day's raw waits from the file's earlier series, which its close adds to
 * the last one's. `closedThrough`: the newest day whose close is done; a day open at a baseline is at or before it,
 * so its close derives nothing. `baseline`: the next merge takes the file as sent. `usedDays`, `usedOutsideDays`,
 * `valueDays`: the closed days the dial was used, used outside the app, got value, for the returns and period flags.
 * `activeDays`: the closed days active, for the active returns. `newDialDay`: the day of the computer's new dial, for
 * its returns. Both stay in this record and are never sent (docs/plans/2026-12-17-dial-active-funnel-design.md).
 * `gapDays`: of each kind, the newest day whose gap was added, which the next gap is counted from; never sent.
 */
export interface DialRecord { series: number | null; sent: Record<string, DialCounts>; earlierWaits: Record<string, DialCounts>
  closedThrough: string | null; baseline: boolean; usedDays: string[]; usedOutsideDays: string[]; valueDays: string[]
  activeDays: string[]; newDialDay: string | null; gapDays: GapDays }
export interface DialAdd { metric: DialUsageMetric; day: string; value: number }

const DAY = 86_400_000
// Weeks start on Monday, and 28-day periods count from the same Monday (Decision 3).
const PERIOD_START = Date.parse('1970-01-05T00:00:00.000Z')
const DESKTOP_WINDOW_DAYS = 28
const RETURN_LAGS = [1, 7, 28] as const
const fileNames = new Set<string>(DIAL_FILE_METRICS)
const deviceNames = new Set<string>(DIAL_DEVICE_METRICS)
const flagNames = new Set<string>(DIAL_FLAG_METRICS)
// The raw waits each kind of day turns into (Decision 1). An answer on the dial is use, so an unused day has none.
const USED_DAY_WAITS = [
  ...DIAL_WAIT_BUCKETS.flatMap(b => [[`dial_wait_dial_${b}`, `dial_wait_used_day_dial_${b}`],
    [`dial_wait_elsewhere_${b}`, `dial_wait_used_day_elsewhere_${b}`]] as const),
  ['dial_wait_none', 'dial_wait_used_day_none'],
] as const
const UNUSED_DAY_WAITS = [
  ...DIAL_WAIT_BUCKETS.map(b => [`dial_wait_elsewhere_${b}`, `dial_wait_unused_day_elsewhere_${b}`] as const),
  ['dial_wait_none', 'dial_wait_unused_day_none'],
] as const

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const midnight = (day: string): number => Date.parse(`${day}T00:00:00.000Z`)
const shift = (day: string, days: number): string => new Date(midnight(day) + days * DAY).toISOString().slice(0, 10)
const calendarDay = (day: unknown): day is string =>
  typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(midnight(day)) && shift(day, 0) === day
const period = (day: string, days: number): number => Math.floor((midnight(day) - PERIOD_START) / (days * DAY))
const latest = (day: string | null, other: string): string => day === null || other > day ? other : day

/** Known names with whole values in (0, DIAL_USAGE_MAX_COUNT], a flag only at 1; the rest dropped one by one, unsaid. */
function cleanCounts(raw: Record<string, unknown>): DialCounts {
  const counts: DialCounts = {}
  for (const [name, value] of Object.entries(raw)) {
    if (fileNames.has(name) && typeof value === 'number' && Number.isSafeInteger(value) && value > 0
        && value <= DIAL_USAGE_MAX_COUNT && (value === 1 || !flagNames.has(name))) counts[name as DialFileMetric] = value
  }
  return counts
}

/**
 * The devices' file, when its stamp changed since [last]. Only the dial's names reach the result and nothing of what
 * is dropped is logged. `bad`: past its bound, of another version or shape, or not readable; a stamp comes back only
 * for what was judged, so a read that failed is tried again at the next tick.
 */
export function readDialFile(file: string, validDay: (day: string) => boolean, last?: DialStamp): { read: DialRead; stamp?: DialStamp } {
  let stamp: DialStamp
  try {
    const stat = statSync(file, { throwIfNoEntry: false })
    if (!stat) return { read: { state: 'none' } }
    stamp = { mtimeMs: stat.mtimeMs, size: stat.size }
  } catch {
    return { read: { state: 'bad' } }
  }
  if (last?.mtimeMs === stamp.mtimeMs && last.size === stamp.size) return { read: { state: 'same' }, stamp }
  if (stamp.size > DIAL_USAGE_FILE_MAX_BYTES) return { read: { state: 'bad' }, stamp }
  // The text as it is: the devices are the file's one writer and replace what does not parse at their next write,
  // so this reader never sets it aside.
  const read = readState(file, 'cache', (text) => text)
  if (read.state !== 'ok') return { read: { state: 'bad' } }
  let value: Record<string, unknown>
  try {
    value = jsonObject(read.value)
  } catch {
    return { read: { state: 'bad' }, stamp }
  }
  const { version, series, days } = value
  // A series above 0, as the devices write it (cable/dialUsageFile.ts): the gateway's -1 never comes from a file.
  if (version !== DIAL_USAGE_FILE_VERSION || !Number.isSafeInteger(series) || (series as number) <= 0 || !isRecord(days)) {
    return { read: { state: 'bad' }, stamp }
  }
  const kept: Record<string, DialCounts> = {}
  for (const [day, counts] of Object.entries(days)) if (validDay(day) && isRecord(counts)) kept[day] = cleanCounts(counts)
  return { read: { state: 'ok', file: { series: series as number, days: kept } }, stamp }
}

/** [baseline]: the first merge takes the file as sent, so nothing it held before is reported. */
export function freshDialRecord(baseline: boolean): DialRecord {
  return { series: null, sent: {}, earlierWaits: {}, closedThrough: null, baseline, usedDays: [], usedOutsideDays: [],
    valueDays: [], activeDays: [], newDialDay: null, gapDays: {} }
}

/** A record read back from the gateway's queue file: each field rebuilt, anything else dropped. */
export function cleanDialRecord(value: unknown, validDay: (day: string) => boolean): DialRecord {
  // A queue file from before the dial's counts has no record: the devices' file came with them, so none of it was sent.
  if (!isRecord(value)) return freshDialRecord(false)
  const byDay = (field: unknown): Record<string, DialCounts> => {
    const result: Record<string, DialCounts> = {}
    if (isRecord(field)) for (const [day, counts] of Object.entries(field)) if (validDay(day) && isRecord(counts)) result[day] = cleanCounts(counts)
    return result
  }
  const days = (list: unknown): string[] => Array.isArray(list)
    ? [...new Set(list.filter((day): day is string => typeof day === 'string' && validDay(day)))].sort() : []
  const gapDays: GapDays = {}
  for (const kind of DIAL_GAP_KINDS) {
    const day = isRecord(value.gapDays) ? value.gapDays[kind] : null
    if (calendarDay(day)) gapDays[kind] = day
  }
  return { series: Number.isSafeInteger(value.series) ? value.series as number : null, sent: byDay(value.sent),
    earlierWaits: byDay(value.earlierWaits),
    // Kept past the window and ahead of the clock: forgetting it would reopen, and send again, every day it closed.
    closedThrough: calendarDay(value.closedThrough) ? value.closedThrough : null,
    baseline: value.baseline === true, usedDays: days(value.usedDays), usedOutsideDays: days(value.usedOutsideDays),
    // A queue file from before the value counts, or the active funnel, has none of them, so reads as [] and null.
    valueDays: days(value.valueDays), activeDays: days(value.activeDays),
    newDialDay: typeof value.newDialDay === 'string' && validDay(value.newDialDay) ? value.newDialDay : null,
    // As closedThrough: forgetting a day ahead of the clock would count its gap again.
    gapDays }
}

/**
 * Merges [file] into [record]: each device name adds what the file holds over what was sent, then each day before
 * [closeBefore] closes, oldest first, with what only the gateway derives. Never counts twice across a restart of
 * either side: a new series (the file made again) keeps the flags sent, forgets the event counts sent and keeps the
 * raw waits apart for the close, and a closed day's later changes add nothing.
 */
export function mergeDial(record: DialRecord, file: DialFileRead, at: { closeBefore: string; desktopDays: readonly string[];
  validDay: (day: string) => boolean }): { record: DialRecord; adds: DialAdd[] } {
  const adds: DialAdd[] = []
  const usedDays = record.usedDays.filter(at.validDay), usedOutsideDays = record.usedOutsideDays.filter(at.validDay)
  const valueDays = record.valueDays.filter(at.validDay), activeDays = record.activeDays.filter(at.validDay)
  let newDialDay = record.newDialDay !== null && at.validDay(record.newDialDay) ? record.newDialDay : null
  const gapDays = { ...record.gapDays }
  let closedThrough = latest(record.closedThrough, shift(at.closeBefore, -1))
  if (record.baseline) {
    // Sharing turned on again, or another account: what the file holds is taken as sent, and the days still open
    // close without a derivation, so nothing from before reaches a report, not even as a twin or a period flag.
    const sent: Record<string, DialCounts> = {}
    for (const [day, counts] of Object.entries(file.days)) if (day >= at.closeBefore) {
      sent[day] = { ...counts }
      closedThrough = latest(closedThrough, day)
    }
    return { record: { series: file.series, sent, earlierWaits: {}, closedThrough, baseline: false, usedDays,
      usedOutsideDays, valueDays, activeDays, newDialDay, gapDays }, adds }
  }
  const newSeries = file.series !== record.series
  const sent: Record<string, DialCounts> = {}, earlierWaits: Record<string, DialCounts> = {}
  for (const [day, counts] of Object.entries(record.sent)) if (at.validDay(day)) {
    sent[day] = newSeries ? Object.fromEntries(Object.entries(counts).filter(([name]) => flagNames.has(name))) : { ...counts }
    // The new series counts its waits from nothing: what the earlier ones held stays apart, for the close.
    const waits = { ...record.earlierWaits[day] }
    if (newSeries) for (const name of DIAL_WAIT_RAW_METRICS) if (counts[name]) waits[name] = (waits[name] ?? 0) + counts[name]
    if (Object.keys(waits).length) earlierWaits[day] = waits
  }
  for (const day of Object.keys(file.days).sort()) {
    if (!sent[day]) {
      if (record.closedThrough !== null && day <= record.closedThrough) continue
      sent[day] = {}
    }
    const taken = sent[day], fresh = new Set<string>()
    for (const [name, value] of Object.entries(file.days[day]) as [DialFileMetric, number][]) {
      const before = taken[name] ?? 0
      if (before === 0) fresh.add(name)
      if (value > before && deviceNames.has(name)) adds.push({ metric: name as DialUsageMetric, day, value: value - before })
      // The most ever taken: a count that went down and up again adds only past it.
      taken[name] = Math.max(before, value)
    }
    // With the day's flag, not at the close: a computer off for days after closes too late for the backend. Never for a
    // day up to the last one counted, as after a restart or a clock set back.
    for (const kind of DIAL_GAP_KINDS) {
      const last = gapDays[kind]
      if (!fresh.has(`dial_${kind}_installation_days`) || (last !== undefined && day <= last)) continue
      const gap = last === undefined ? 7 : (midnight(day) - midnight(last)) / DAY
      adds.push({ metric: `dial_${kind}_gap_${DIAL_GAPS[Math.min(gap, 7) - 1]}_installation_days`, day, value: 1 })
      gapDays[kind] = day
    }
  }
  const add = (metric: DialUsageMetric, day: string, value = 1): void => { adds.push({ metric, day, value }) }
  for (const day of Object.keys(sent).sort()) {
    if (day >= at.closeBefore) break
    const counts = sent[day], earlier = earlierWaits[day] ?? {}
    delete sent[day]
    delete earlierWaits[day]
    if (record.closedThrough !== null && day <= record.closedThrough) continue
    const used = counts.dial_used_installation_days === 1
    const first = (days: string[], length: number): boolean => !days.some(other => period(other, length) === period(day, length))
    const outside = !at.desktopDays.some(desktop => desktop >= shift(day, 1 - DESKTOP_WINDOW_DAYS) && desktop <= day)
    if (outside) {
      if (counts.dial_connected_installation_days === 1) add('dial_connected_outside_app_installation_days', day)
      if (used) add('dial_used_outside_app_installation_days', day)
      if (counts.dial_first_use_installations === 1) add('dial_first_use_outside_app_installations', day)
    }
    if (used) {
      // A return goes on its own day: the backend takes a report for the last three days only, so one on the earlier
      // day would be refused at N+7 and N+28. Outside the app is the earlier day's.
      for (const lag of RETURN_LAGS) {
        const cohort = shift(day, -lag)
        if (usedDays.includes(cohort)) add(`dial_d${lag}_returning_installations`, day)
        if (usedOutsideDays.includes(cohort)) add(`dial_d${lag}_returning_outside_app_installations`, day)
      }
      if (first(usedDays, 7)) add('dial_used_week_installations', day)
      if (first(usedDays, 28)) add('dial_used_28d_installations', day)
      if (outside && first(usedOutsideDays, 7)) add('dial_used_outside_app_week_installations', day)
      if (outside && first(usedOutsideDays, 28)) add('dial_used_outside_app_28d_installations', day)
      usedDays.push(day)
      if (outside) usedOutsideDays.push(day)
    }
    if (counts.dial_value_installation_days === 1) {
      if (first(valueDays, 7)) add('dial_value_week_installations', day)
      if (first(valueDays, 28)) add('dial_value_28d_installations', day)
      valueDays.push(day)
    }
    // A new dial counts on the day its dial is first plugged in (Decided 5). The funnel's base stays required, so a day
    // from older devices, which cannot say whether it was active, is none (Decided 3). Its day stays in this record,
    // never sent.
    const active = counts.dial_active_installation_days === 1
    if (counts.dial_funnel_connected_installation_days === 1 && counts.dial_first_attach_installations === 1) {
      newDialDay = day
      add('dial_new_installations', day)
      if (active) add('dial_new_active_installations', day)
    }
    if (active) {
      for (const lag of RETURN_LAGS) {
        const cohort = shift(day, -lag)
        if (activeDays.includes(cohort)) add(`dial_active_d${lag}_returning_installations`, day)
        if (newDialDay === cohort) add(`dial_new_d${lag}_returning_installations`, day)
      }
      activeDays.push(day)
    }
    // Its use can be on the day before, as a wait can end past midnight, or unseen, as an unplug before a send returns:
    // an answer on the dial alone makes the day a used one for its waits.
    const waitsUsed = used || DIAL_WAIT_BUCKETS.some(b => earlier[`dial_wait_dial_${b}`] || counts[`dial_wait_dial_${b}`])
    let waited = false
    for (const [raw, derived] of waitsUsed ? USED_DAY_WAITS : UNUSED_DAY_WAITS) {
      const value = (earlier[raw] ?? 0) + (counts[raw] ?? 0)
      if (value) { add(derived, day, value); waited = true }
    }
    if (waited) add(waitsUsed ? 'dial_wait_used_day_installation_days' : 'dial_wait_unused_day_installation_days', day)
  }
  return { record: { series: file.series, sent, earlierWaits, closedThrough, baseline: false, usedDays, usedOutsideDays,
    valueDays, activeDays, newDialDay, gapDays }, adds }
}

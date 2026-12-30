import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AccountCounts } from '../cable/accountUsage.js'
import { createDialUsage, type DialUsage } from '../cable/dialUsage.js'
import { DialUsageFile } from '../cable/dialUsageFile.js'
import { DIAL_USAGE_FILE, DIAL_USAGE_FILE_MAX_BYTES, DIAL_USAGE_MAX_COUNT } from '../lib/dialUsageContract.js'
import { cleanDialRecord, freshDialRecord, mergeDial, readDialFile, type DialAdd, type DialFileRead,
  type DialRecord } from './dialUsage.js'

const DAY = 86_400_000
// A Monday, and the first day of a 28-day period counted from 1970-01-05.
const TODAY = '2026-11-23'
const shift = (day: string, days: number): string => new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10)
/** The gateway's window: a calendar day within the last 35, [today] included. */
const within = (today: string) => (day: string): boolean => {
  const stamp = Date.parse(`${day}T00:00:00Z`)
  return /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(stamp) && shift(day, 0) === day
    && day <= today && day > shift(today, -35)
}
const fileOf = (days: DialFileRead['days'], series = 1): DialFileRead => ({ series, days })
/** A merge on the day before [closeBefore] closes, with the gateway's clock on [closeBefore]. */
const merge = (record: DialRecord, file: DialFileRead, closeBefore: string, desktopDays: string[] = []) =>
  mergeDial(record, file, { closeBefore, desktopDays, validDay: within(closeBefore) })
/** Each add as `<day> <name>`, summed: a name added twice for a day shows. */
const totals = (adds: DialAdd[], only?: RegExp): Record<string, number> => {
  const result: Record<string, number> = {}
  for (const { metric, day, value } of adds) if (!only || only.test(metric)) result[`${day} ${metric}`] = (result[`${day} ${metric}`] ?? 0) + value
  return result
}

/** Nothing is counted by account here: accountUsage.spec.ts has that file. */
const NO_ACCOUNT: AccountCounts = { dial: () => undefined, attached: () => [], connected: () => {}, count: () => {}, agent: () => {}, turn: () => {} }

describe('the devices\' file, read by the gateway', () => {
  let dir: string, path: string
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'harness-dial-usage-')); path = join(dir, DIAL_USAGE_FILE) })
  afterEach(() => { vi.restoreAllMocks(); rmSync(dir, { recursive: true, force: true }) })
  const write = (value: unknown): void => writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value))

  it('reads only the vocabulary and logs nothing', () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map(level => vi.spyOn(console, level).mockImplementation(() => {}))
    write({ version: 1, series: 7, connectedBefore: true, usedBefore: true, days: {
      [TODAY]: { dial_connected_installation_days: 1, dial_open_ok: 3, dial_wait_none: 2,
        dial_not_a_name: 1, PRIVATE_PROJECT_CANARY: 5, constructor: 1, dial_connected_outside_app_installation_days: 1,
        // Retired: an older CLI's.
        dial_notice_answered_10m: 4,
        dial_open_failed: 1.5, dial_voice_delivered: -1, dial_voice_failed: 0, dial_voice_held: DIAL_USAGE_MAX_COUNT + 1,
        dial_voice_cancelled: '3', dial_used_installation_days: 2 },
      [shift(TODAY, -1)]: [1],
      [shift(TODAY, -34)]: { dial_open_ok: 1 },
      [shift(TODAY, -35)]: { dial_open_ok: 1 },
      [shift(TODAY, 1)]: { dial_open_ok: 1 },
      '2026-02-30': { dial_open_ok: 1 },
      PRIVATE_PROJECT_CANARY: { dial_open_ok: 1 },
    } })
    const { mtimeMs, size } = statSync(path)
    expect(readDialFile(path, within(TODAY))).toEqual({
      read: { state: 'ok', file: { series: 7, days: {
        [TODAY]: { dial_connected_installation_days: 1, dial_open_ok: 3, dial_wait_none: 2 },
        [shift(TODAY, -34)]: { dial_open_ok: 1 },
      } } },
      stamp: { mtimeMs, size },
    })
    for (const spy of spies) expect(spy).not.toHaveBeenCalled()
  })

  it('too large, not JSON, another version: bad', () => {
    const bad = (value: unknown): void => { write(value); expect(readDialFile(path, within(TODAY)).read).toEqual({ state: 'bad' }) }
    bad({ version: 1, series: 1, days: {}, pad: 'x'.repeat(DIAL_USAGE_FILE_MAX_BYTES) })
    bad('{"version": 1, "series"')
    bad('[]')
    bad({ version: 2, series: 1, days: {} })
    bad({ version: 1, series: 1.5, days: {} })
    // The devices write a series above 0 only; the gateway's own -1 marks a baseline spent on no file.
    bad({ version: 1, series: 0, days: {} })
    bad({ version: 1, series: -1, days: {} })
    bad({ version: 1, series: 1, days: [] })
  })

  it('a file that is not JSON stays as the devices left it', () => {
    write('{"version": 1, "series"')
    // Read on two ticks: a cache read sets aside bytes that failed twice.
    expect(readDialFile(path, within(TODAY)).read).toEqual({ state: 'bad' })
    expect(readDialFile(path, within(TODAY)).read).toEqual({ state: 'bad' })
    expect(readFileSync(path, 'utf8')).toBe('{"version": 1, "series"')
    expect(existsSync(`${path}.unreadable`)).toBe(false)
  })

  it('no file: none; unchanged: same, unparsed', () => {
    expect(readDialFile(path, within(TODAY))).toEqual({ read: { state: 'none' } })
    // Whole seconds, so the stamp a write leaves can be put back exactly.
    const at = Date.parse(`${TODAY}T10:00:00Z`) / 1000
    write({ version: 1, series: 1, days: { [TODAY]: { dial_open_ok: 1 } } })
    utimesSync(path, at, at)
    const first = readDialFile(path, within(TODAY))
    expect(first.read).toEqual({ state: 'ok', file: { series: 1, days: { [TODAY]: { dial_open_ok: 1 } } } })
    write({ version: 1, series: 1, days: { [TODAY]: { dial_open_ok: 2 } } })
    utimesSync(path, at, at)
    expect(readDialFile(path, within(TODAY), first.stamp)).toEqual({ read: { state: 'same' }, stamp: first.stamp })
    utimesSync(path, at + 1, at + 1)
    expect(readDialFile(path, within(TODAY), first.stamp).read)
      .toEqual({ state: 'ok', file: { series: 1, days: { [TODAY]: { dial_open_ok: 2 } } } })
  })
})

describe('the gateway\'s merge of the dial\'s day', () => {
  it('a second merge of the same file adds nothing', () => {
    const file = fileOf({ [TODAY]: { dial_connected_installation_days: 1, dial_open_ok: 2 } })
    const one = merge(freshDialRecord(false), file, TODAY)
    expect(totals(one.adds)).toEqual({ [`${TODAY} dial_connected_installation_days`]: 1,
      [`${TODAY} dial_connected_gap_7plus_installation_days`]: 1, [`${TODAY} dial_open_ok`]: 2 })
    expect(merge(one.record, file, TODAY).adds).toEqual([])
    // The gateway restarted: its record came back from its queue file.
    const restarted = cleanDialRecord(JSON.parse(JSON.stringify(one.record)), within(TODAY))
    expect(merge(restarted, file, TODAY).adds).toEqual([])
    expect(totals(merge(restarted, fileOf({ [TODAY]: { dial_connected_installation_days: 1, dial_open_ok: 5 } }), TODAY).adds))
      .toEqual({ [`${TODAY} dial_open_ok`]: 3 })
  })

  it('a new series adds its events again but no flag already sent', () => {
    const one = merge(freshDialRecord(false), fileOf({ [TODAY]: { dial_connected_installation_days: 1,
      dial_used_installation_days: 1, dial_open_ok: 4 } }, 1), TODAY)
    // The devices' file was made again: its counts start over.
    const again = fileOf({ [TODAY]: { dial_connected_installation_days: 1, dial_open_ok: 1, dial_voice_delivered: 2 } }, 2)
    const two = merge(one.record, again, TODAY)
    expect(totals(two.adds)).toEqual({ [`${TODAY} dial_open_ok`]: 1, [`${TODAY} dial_voice_delivered`]: 2 })
    expect(merge(two.record, again, TODAY).adds).toEqual([])
    // The day's use was sent from the first series, so its close still knows it.
    expect(totals(merge(two.record, again, shift(TODAY, 1)).adds, /^dial_used_outside_app_installation_days$/))
      .toEqual({ [`${TODAY} dial_used_outside_app_installation_days`]: 1 })
  })

  it('a new series keeps the open day\'s waits so far', () => {
    const one = merge(freshDialRecord(false), fileOf({ [TODAY]: { dial_connected_installation_days: 1, dial_wait_none: 2,
      dial_wait_elsewhere_under_30s: 1 } }, 1), TODAY)
    // The devices' file made again, twice, with the gateway restarted between: its waits start over each time.
    const two = merge(one.record, fileOf({ [TODAY]: { dial_connected_installation_days: 1, dial_wait_none: 1 } }, 2), TODAY)
    const restarted = cleanDialRecord(JSON.parse(JSON.stringify(two.record)), within(TODAY))
    const three = merge(restarted, fileOf({ [TODAY]: { dial_connected_installation_days: 1, dial_wait_none: 4 } }, 3), TODAY)
    expect(totals(merge(three.record, fileOf({ [TODAY]: { dial_connected_installation_days: 1, dial_wait_none: 4 } }, 3),
      shift(TODAY, 1)).adds, /^dial_wait_/)).toEqual({ [`${TODAY} dial_wait_unused_day_installation_days`]: 1,
      [`${TODAY} dial_wait_unused_day_none`]: 7, [`${TODAY} dial_wait_unused_day_elsewhere_under_30s`]: 1 })
  })

  it('a baseline adds nothing and closes what is past', () => {
    const past = shift(TODAY, -3)
    const day = { dial_connected_installation_days: 1, dial_used_installation_days: 1, dial_open_ok: 2 }
    const base = merge(freshDialRecord(true), fileOf({ [past]: day, [TODAY]: day }), TODAY)
    expect(base.adds).toEqual([])
    expect(base.record.baseline).toBe(false)
    const later = fileOf({ [past]: { ...day, dial_open_ok: 9 }, [TODAY]: { ...day, dial_open_ok: 5, dial_voice_delivered: 1 } })
    expect(totals(merge(base.record, later, TODAY).adds))
      .toEqual({ [`${TODAY} dial_open_ok`]: 3, [`${TODAY} dial_voice_delivered`]: 1 })
  })

  it('a day open at a baseline closes without a derivation', () => {
    const next = shift(TODAY, 1)
    const used = { dial_connected_installation_days: 1, dial_used_installation_days: 1 }
    const base = merge(freshDialRecord(true), fileOf({ [TODAY]: { ...used, dial_first_use_installations: 1,
      dial_wait_elsewhere_under_30s: 2 } }), TODAY)
    // What the day held before the baseline is never sent, not even as an outside-app twin, a period flag or a wait.
    const closed = merge(base.record, fileOf({ [TODAY]: { ...used, dial_first_use_installations: 1,
      dial_wait_elsewhere_under_30s: 2 }, [next]: used }), next)
    expect(totals(closed.adds)).toEqual({ [`${next} dial_connected_installation_days`]: 1,
      [`${next} dial_connected_gap_7plus_installation_days`]: 1,
      [`${next} dial_used_installation_days`]: 1 })
    // The next day is the baseline's first to derive, and it returns to no day before it.
    expect(totals(merge(closed.record, fileOf({ [next]: used }), shift(next, 1)).adds)).toEqual({
      [`${next} dial_connected_outside_app_installation_days`]: 1, [`${next} dial_used_outside_app_installation_days`]: 1,
      [`${next} dial_used_week_installations`]: 1, [`${next} dial_used_28d_installations`]: 1,
      [`${next} dial_used_outside_app_week_installations`]: 1, [`${next} dial_used_outside_app_28d_installations`]: 1,
    })
  })

  it('a count that went down adds nothing', () => {
    const one = merge(freshDialRecord(false), fileOf({ [TODAY]: { dial_open_ok: 5 } }), TODAY)
    const down = merge(one.record, fileOf({ [TODAY]: { dial_open_ok: 3 } }), TODAY)
    expect(down.adds).toEqual([])
    expect(totals(merge(down.record, fileOf({ [TODAY]: { dial_open_ok: 7 } }), TODAY).adds)).toEqual({ [`${TODAY} dial_open_ok`]: 2 })
  })

  it('outside-app twins only with no Desktop day in D−27..D', () => {
    const day = shift(TODAY, -1)
    const file = fileOf({ [day]: { dial_connected_installation_days: 1, dial_used_installation_days: 1,
      dial_first_use_installations: 1 } })
    const twins = (desktopDays: string[]) => totals(merge(freshDialRecord(false), file, TODAY, desktopDays).adds, /outside_app_(installation_days|installations)$/)
    const all = { [`${day} dial_connected_outside_app_installation_days`]: 1, [`${day} dial_used_outside_app_installation_days`]: 1,
      [`${day} dial_first_use_outside_app_installations`]: 1 }
    expect(twins([])).toEqual(all)
    expect(twins([shift(day, -28), shift(day, 1)])).toEqual(all)
    expect(twins([shift(day, -27)])).toEqual({})
    expect(twins([day])).toEqual({})
    expect(totals(merge(freshDialRecord(false), fileOf({ [day]: { dial_connected_installation_days: 1 } }), TODAY).adds, /outside_app/))
      .toEqual({ [`${day} dial_connected_outside_app_installation_days`]: 1 })
  })

  it('returns from D−1, D−7, D−28 go on D, outside by the earlier day', () => {
    const day = shift(TODAY, -1), used = { dial_used_installation_days: 1 }
    const file = fileOf({ [shift(day, -28)]: used, [shift(day, -7)]: used, [shift(day, -1)]: used, [day]: used })
    // Desktop opened on D−7: that day and the ones after are in the app, D−28 is outside it.
    expect(totals(merge(freshDialRecord(false), file, TODAY, [shift(day, -7)]).adds, /returning/)).toEqual({
      [`${day} dial_d1_returning_installations`]: 1,
      [`${day} dial_d7_returning_installations`]: 1,
      [`${day} dial_d28_returning_installations`]: 1,
      [`${day} dial_d28_returning_outside_app_installations`]: 1,
    })
  })

  // A day as the devices that count active leave it, and a computer's first plug-in ever.
  const active = { dial_funnel_connected_installation_days: 1, dial_active_installation_days: 1 }
  const first = { dial_first_attach_installations: 1 }

  it('active returns from D−1, D−7, D−28 go on D, from active days alone (#5604)', () => {
    const day = shift(TODAY, -1)
    const days = [shift(day, -28), shift(day, -7), shift(day, -1), day]
    const { record, adds } = merge(freshDialRecord(false), fileOf(Object.fromEntries(days.map(d => [d, active]))), TODAY)
    expect(totals(adds, /^dial_active_d/)).toEqual({
      [`${day} dial_active_d1_returning_installations`]: 1,
      [`${day} dial_active_d7_returning_installations`]: 1,
      [`${day} dial_active_d28_returning_installations`]: 1,
    })
    expect(record.activeDays).toEqual(days)
    // An older CLI's used day is not active.
    const older = fileOf({ [shift(day, -1)]: { dial_used_installation_days: 1 }, [day]: active })
    expect(totals(merge(freshDialRecord(false), older, TODAY).adds, /^dial_active_d/)).toEqual({})
  })

  it('a new dial: its first plug-in on a day with the funnel base (#5604)', () => {
    const day = shift(TODAY, -1)
    const close = (counts: DialFileRead['days'][string]) => merge(freshDialRecord(false), fileOf({ [day]: counts }), TODAY)
    const both = close({ ...active, ...first })
    expect(totals(both.adds, /^dial_new_/))
      .toEqual({ [`${day} dial_new_installations`]: 1, [`${day} dial_new_active_installations`]: 1 })
    expect(both.record.newDialDay).toBe(day)
    expect(totals(close({ dial_funnel_connected_installation_days: 1, ...first }).adds, /^dial_new_/))
      .toEqual({ [`${day} dial_new_installations`]: 1 })
    // Older devices set no funnel base: their first connection is no new dial, and no date is kept.
    const older = close({ dial_connected_installation_days: 1, dial_used_installation_days: 1, ...first })
    expect(totals(older.adds, /^dial_new_/)).toEqual({})
    expect(older.record.newDialDay).toBeNull()
    expect(totals(close(active).adds, /^dial_new_/)).toEqual({})
    // A first agent is no longer the new dial's day.
    const firstAgent = close({ ...active, dial_first_agent_first_1m_to_3m_installations: 1 })
    expect(totals(firstAgent.adds, /^dial_new_/)).toEqual({})
    expect(firstAgent.record.newDialDay).toBeNull()
  })

  it('a new dial active again on exactly N+1, N+7 and N+28, across a restart (#5604)', () => {
    const n = shift(TODAY, -29)
    const one = merge(freshDialRecord(false), fileOf({ [n]: { ...active, ...first }, [shift(n, 1)]: active,
      [shift(n, 2)]: active }), shift(n, 3))
    const restarted = cleanDialRecord(JSON.parse(JSON.stringify(one.record)), within(shift(n, 8)))
    const two = merge(restarted, fileOf({ [shift(n, 7)]: active }), shift(n, 8))
    const three = merge(two.record, fileOf({ [shift(n, 28)]: active }), TODAY)
    expect(totals([...one.adds, ...two.adds, ...three.adds], /^dial_new_d/)).toEqual({
      [`${shift(n, 1)} dial_new_d1_returning_installations`]: 1,
      [`${shift(n, 7)} dial_new_d7_returning_installations`]: 1,
      [`${shift(n, 28)} dial_new_d28_returning_installations`]: 1,
    })
  })

  it('a baseline keeps the active days and the new-dial day, and derives no funnel row (#5604)', () => {
    const day = shift(TODAY, -1)
    const { record } = merge(freshDialRecord(false), fileOf({ [day]: { ...active, ...first } }), TODAY)
    const file = fileOf({ [TODAY]: { ...active, ...first } })
    const base = merge({ ...record, baseline: true }, file, TODAY)
    expect(base.record.activeDays).toEqual([day])
    expect(base.record.newDialDay).toBe(day)
    // The day open at the baseline closes with no derivation: no return to D−1, no second new dial.
    expect(merge(base.record, file, shift(TODAY, 1)).adds.filter(({ metric }) => /^dial_(active_d|new_)/.test(metric))).toEqual([])
  })

  // docs/product-measurement.md, "How many dials are active, or plugged in, in any 7 days?": the names written out from it.
  describe.each([
    ['active', 'dial_active_installation_days', active],
    ['connected', 'dial_connected_installation_days', { dial_connected_installation_days: 1 }],
  ] as const)('the %s gaps (#6012)', (kind, dayFlag, flagged) => {
    const GAPS = ['1', '2', '3', '4', '5', '6', '7plus'].map(gap => `dial_${kind}_gap_${gap}_installation_days`)
    const gaps = (adds: DialAdd[]) => totals(adds, /_gap_/)

    it('add up to the distinct computers of any 7 days', () => {
      // A fixed seed: the same random days at every run.
      let seed = 6012
      const random = (): number => { seed = (seed * 48_271) % 2_147_483_647; return seed / 2_147_483_647 }
      const length = 35, day = (n: number): string => shift(TODAY, n)
      const sums: Record<string, number> = {}
      const computers = [0.03, 0.1, 0.2, 0.4, 0.7, 1].flatMap(odds => [0, 1, 2].map(() =>
        Array.from({ length }, () => random() < odds)))
      for (const activeOn of computers) {
        let record = freshDialRecord(false)
        const days: DialFileRead['days'] = {}
        activeOn.forEach((isActive, n) => {
          if (isActive) days[day(n)] = flagged
          // Yesterday closes at every other merge only, so its flag is read from an open day too.
          const { record: next, adds } = mergeDial(record, fileOf(days), { closeBefore: day(n % 2 ? n : n - 1), desktopDays: [],
            validDay: within(day(n)) })
          for (const [name, value] of Object.entries(gaps(adds))) sums[name] = (sums[name] ?? 0) + value
          record = next
        })
      }
      const over = (n: number, k: number): number => GAPS.slice(k).reduce((sum, name) => sum + (sums[`${day(n)} ${name}`] ?? 0), 0)
      for (let last = 6; last < length; last++) {
        const byFormula = [0, 1, 2, 3, 4, 5, 6].reduce((sum, k) => sum + over(last - 6 + k, k), 0)
        expect(byFormula, day(last)).toBe(computers.filter(activeOn => activeOn.slice(last - 6, last + 1).includes(true)).length)
      }
    })

    it('a day counts its gap that same day, once, across restarts and a file made again', () => {
      const on = (n: number): string => shift(TODAY, n)
      const reread = (record: DialRecord, today: string): DialRecord => cleanDialRecord(JSON.parse(JSON.stringify(record)), within(today))
      // A first ever day. It is still open: nothing waits for its close.
      const one = merge(freshDialRecord(false), fileOf({ [TODAY]: flagged }), TODAY)
      expect(gaps(one.adds)).toEqual({ [`${TODAY} dial_${kind}_gap_7plus_installation_days`]: 1 })
      let record = reread(one.record, TODAY)
      const again = merge(record, fileOf({ [TODAY]: flagged }), TODAY)
      expect(gaps(again.adds)).toEqual({})
      expect(gaps(merge(again.record, fileOf({ [TODAY]: flagged }, 2), TODAY).adds)).toEqual({})
      expect(gaps(merge(again.record, fileOf({ [TODAY]: flagged }), on(1)).adds)).toEqual({})
      // Then 1, 6, 7 and 8 days later, with a restart before each.
      for (const [n, gap] of [[1, '1'], [7, '6'], [14, '7plus'], [22, '7plus']] as const) {
        const next = merge(reread(record, on(n)), fileOf({ [on(n)]: flagged }), on(n))
        expect(gaps(next.adds), on(n)).toEqual({ [`${on(n)} dial_${kind}_gap_${gap}_installation_days`]: 1 })
        record = next.record
      }
      // A day without the flag has no gap.
      expect(gaps(merge(record, fileOf({ [on(23)]: { dial_used_installation_days: 1 } }), on(23)).adds)).toEqual({})
    })

    it('a clock set back a day counts no gap twice', () => {
      const tomorrow = shift(TODAY, 1)
      const reread = (record: DialRecord, today: string): DialRecord => cleanDialRecord(JSON.parse(JSON.stringify(record)), within(today))
      const one = merge(freshDialRecord(false), fileOf({ [tomorrow]: flagged }), tomorrow)
      expect(gaps(one.adds)).toEqual({ [`${tomorrow} dial_${kind}_gap_7plus_installation_days`]: 1 })
      // Back a day, active there too, then the first day again.
      const back = merge(reread(one.record, TODAY), fileOf({ [TODAY]: flagged }), TODAY)
      expect(gaps(back.adds)).toEqual({})
      const returned = merge(reread(back.record, tomorrow), fileOf({ [TODAY]: flagged, [tomorrow]: flagged }), tomorrow)
      expect(gaps(returned.adds)).toEqual({})
      // Back within the minute the day before is still open, so its other flags still go.
      const open = mergeDial(freshDialRecord(false), fileOf({ [tomorrow]: flagged }),
        { closeBefore: TODAY, desktopDays: [], validDay: within(tomorrow) })
      const early = merge(open.record, fileOf({ [TODAY]: flagged }), TODAY)
      expect(totals(early.adds, new RegExp(`^dial_${kind}_`))).toEqual({ [`${TODAY} ${dayFlag}`]: 1 })
    })

    it('a day taken as sent at a baseline is no earlier day', () => {
      const base = merge(freshDialRecord(true), fileOf({ [TODAY]: flagged }), TODAY)
      expect(gaps(base.adds)).toEqual({})
      const next = shift(TODAY, 1)
      expect(gaps(merge(base.record, fileOf({ [TODAY]: flagged, [next]: flagged }), next).adds))
        .toEqual({ [`${next} dial_${kind}_gap_7plus_installation_days`]: 1 })
    })
  })

  it('a day plugged in but not active counts a connected gap alone, each from its own last day (#6012)', () => {
    const plugged = { dial_connected_installation_days: 1 }, both = { ...plugged, ...active }, day = (n: number) => shift(TODAY, n)
    const { adds } = merge(freshDialRecord(false), fileOf({ [day(0)]: both, [day(2)]: plugged, [day(3)]: both }), day(3))
    expect(totals(adds, /_gap_/)).toEqual({
      [`${day(0)} dial_connected_gap_7plus_installation_days`]: 1, [`${day(0)} dial_active_gap_7plus_installation_days`]: 1,
      [`${day(2)} dial_connected_gap_2_installation_days`]: 1,
      [`${day(3)} dial_connected_gap_1_installation_days`]: 1, [`${day(3)} dial_active_gap_3_installation_days`]: 1,
    })
  })

  it('waits go to the used or the unused day, with its flag', () => {
    const elsewhereDay = shift(TODAY, -4), usedDay = shift(TODAY, -3), unusedDay = shift(TODAY, -2), noWait = shift(TODAY, -1)
    const file = fileOf({
      [elsewhereDay]: { dial_connected_installation_days: 1, dial_used_installation_days: 1, dial_wait_elsewhere_under_30s: 1 },
      [usedDay]: { dial_connected_installation_days: 1, dial_used_installation_days: 1, dial_wait_dial_under_30s: 2,
        dial_wait_elsewhere_over_10m: 1, dial_wait_none: 1 },
      [unusedDay]: { dial_connected_installation_days: 1, dial_wait_elsewhere_30s_to_2m: 3, dial_wait_none: 2 },
      [noWait]: { dial_connected_installation_days: 1 },
    })
    const adds = merge(freshDialRecord(false), file, TODAY).adds
    expect(totals(adds, /^dial_wait_/)).toEqual({
      [`${elsewhereDay} dial_wait_used_day_installation_days`]: 1, [`${elsewhereDay} dial_wait_used_day_elsewhere_under_30s`]: 1,
      [`${usedDay} dial_wait_used_day_installation_days`]: 1, [`${usedDay} dial_wait_used_day_dial_under_30s`]: 2,
      [`${usedDay} dial_wait_used_day_elsewhere_over_10m`]: 1, [`${usedDay} dial_wait_used_day_none`]: 1,
      [`${unusedDay} dial_wait_unused_day_installation_days`]: 1, [`${unusedDay} dial_wait_unused_day_elsewhere_30s_to_2m`]: 3,
      [`${unusedDay} dial_wait_unused_day_none`]: 2,
    })
  })

  // A voice or a tap late in a UTC day, whose wait ended past midnight, or an unplug before the send returned.
  it('an answer on the dial on a day with no other use is a used day\'s, its other waits with it', () => {
    const day = shift(TODAY, -1)
    const answered = { dial_connected_installation_days: 1, dial_wait_dial_under_30s: 1, dial_wait_elsewhere_over_10m: 1, dial_wait_none: 1 }
    const expected = { [`${day} dial_wait_used_day_installation_days`]: 1, [`${day} dial_wait_used_day_dial_under_30s`]: 1,
      [`${day} dial_wait_used_day_elsewhere_over_10m`]: 1, [`${day} dial_wait_used_day_none`]: 1 }
    const closed = merge(freshDialRecord(false), fileOf({ [day]: answered }), TODAY)
    expect(totals(closed.adds, /^dial_(wait|used)_/)).toEqual(expected)
    expect(closed.record.usedDays).toEqual([])
    // The same from a series the file had before it was made again.
    const one = merge(freshDialRecord(false), fileOf({ [day]: answered }, 1), day)
    const two = merge(one.record, fileOf({ [day]: { dial_connected_installation_days: 1 } }, 2), TODAY)
    expect(totals(two.adds, /^dial_(wait|used)_/)).toEqual(expected)
  })

  describe('every kind of day closed', () => {
    const DIAL_WAITS = { dial_wait_dial_under_30s: 1, dial_wait_dial_over_10m: 2 }
    const ELSEWHERE_WAITS = { dial_wait_elsewhere_under_30s: 4, dial_wait_elsewhere_2m_to_10m: 8 }
    const NO_ANSWER = { dial_wait_none: 16 }
    const kinds = [false, true].flatMap(used => [false, true].flatMap(dial => [false, true].flatMap(elsewhere => [false, true].map(none => ({
      name: [used && 'used', dial && 'dial', elsewhere && 'elsewhere', none && 'none'].filter(Boolean).join(', '),
      used: used ? { dial_used_installation_days: 1 } : {},
      waits: { ...(dial ? DIAL_WAITS : {}), ...(elsewhere ? ELSEWHERE_WAITS : {}), ...(none ? NO_ANSWER : {}) },
    })))))
    const day = shift(TODAY, -1)
    const closedWaits = ({ used, waits }: typeof kinds[number]) =>
      merge(freshDialRecord(false), fileOf({ [day]: { dial_connected_installation_days: 1, ...used, ...waits } }), TODAY).adds
        .filter(({ metric }) => /^dial_wait_(used|unused)_day_/.test(metric))

    it.each(kinds)('is in one group only: $name', (kind) => {
      const groups = new Set(closedWaits(kind).map(({ metric }) => metric.split('_')[2]))
      expect(groups.size).toBe(Object.keys(kind.waits).length ? 1 : 0)
    })

    it.each(kinds)('reports the waits it held: $name', (kind) => {
      const held: number[] = Object.values(kind.waits)
      const reported = closedWaits(kind).filter(({ metric }) => !metric.endsWith('_installation_days')).map(({ value }) => value)
      expect(reported.sort((a, b) => a - b)).toEqual(held.sort((a, b) => a - b))
    })
  })

  it('a closed day adds nothing more', () => {
    const day = shift(TODAY, -1)
    const one = merge(freshDialRecord(false), fileOf({ [day]: { dial_connected_installation_days: 1, dial_open_ok: 1 } }), TODAY)
    expect(totals(one.adds, /^dial_(connected_installation_days|open_ok)$/))
      .toEqual({ [`${day} dial_connected_installation_days`]: 1, [`${day} dial_open_ok`]: 1 })
    const changed = { [day]: { dial_connected_installation_days: 1, dial_used_installation_days: 1, dial_open_ok: 5, dial_wait_none: 1 } }
    expect(merge(one.record, fileOf(changed), TODAY).adds).toEqual([])
    expect(merge(one.record, fileOf(changed, 2), TODAY).adds).toEqual([])
  })

  it('sent holds only days not closed', () => {
    const counts = { dial_open_ok: 1 }
    const { record } = merge(freshDialRecord(false), fileOf({ [shift(TODAY, -2)]: counts, [shift(TODAY, -1)]: counts, [TODAY]: counts }), TODAY)
    expect(record.sent).toEqual({ [TODAY]: counts })
    expect(record.closedThrough).toBe(shift(TODAY, -1))
  })

  it('the period flags once a week and once a 28-day period', () => {
    // TODAY starts a week and a 28-day period: the Sunday before is in the last ones.
    const used = { dial_used_installation_days: 1 }
    const days = [shift(TODAY, -1), TODAY, shift(TODAY, 2), shift(TODAY, 7)]
    const one = merge(freshDialRecord(false), fileOf(Object.fromEntries(days.map(day => [day, used]))), shift(TODAY, 8))
    const flags = (adds: DialAdd[]) => totals(adds, /_(week|28d)_installations$/)
    expect(flags(one.adds)).toEqual({
      [`${shift(TODAY, -1)} dial_used_week_installations`]: 1, [`${shift(TODAY, -1)} dial_used_28d_installations`]: 1,
      [`${shift(TODAY, -1)} dial_used_outside_app_week_installations`]: 1, [`${shift(TODAY, -1)} dial_used_outside_app_28d_installations`]: 1,
      [`${TODAY} dial_used_week_installations`]: 1, [`${TODAY} dial_used_28d_installations`]: 1,
      [`${TODAY} dial_used_outside_app_week_installations`]: 1, [`${TODAY} dial_used_outside_app_28d_installations`]: 1,
      [`${shift(TODAY, 7)} dial_used_week_installations`]: 1, [`${shift(TODAY, 7)} dial_used_outside_app_week_installations`]: 1,
    })
    // After a restart of the gateway, a later day of that week and period adds no period flag.
    const restarted = cleanDialRecord(JSON.parse(JSON.stringify(one.record)), within(shift(TODAY, 9)))
    expect(flags(merge(restarted, fileOf({ [shift(TODAY, 8)]: used }), shift(TODAY, 9)).adds)).toEqual({})
  })

  it('the value period flags once a week and once a 28-day period, across a restart and a baseline', () => {
    const value = { dial_value_installation_days: 1 }
    const days = [shift(TODAY, -1), TODAY, shift(TODAY, 2), shift(TODAY, 7)]
    const one = merge(freshDialRecord(false), fileOf(Object.fromEntries(days.map(day => [day, value]))), shift(TODAY, 8))
    const flags = (adds: DialAdd[]) => totals(adds, /^dial_value_(week|28d)_installations$/)
    expect(flags(one.adds)).toEqual({
      [`${shift(TODAY, -1)} dial_value_week_installations`]: 1, [`${shift(TODAY, -1)} dial_value_28d_installations`]: 1,
      [`${TODAY} dial_value_week_installations`]: 1, [`${TODAY} dial_value_28d_installations`]: 1,
      [`${shift(TODAY, 7)} dial_value_week_installations`]: 1,
    })
    // The day's flag goes as it comes; a day with no value derives none.
    expect(totals(one.adds, /^dial_value_installation_days$/)).toEqual(Object.fromEntries(days.map(day => [`${day} dial_value_installation_days`, 1])))
    expect(one.record.valueDays).toEqual(days)
    const restarted = cleanDialRecord(JSON.parse(JSON.stringify(one.record)), within(shift(TODAY, 9)))
    expect(flags(merge(restarted, fileOf({ [shift(TODAY, 8)]: value }), shift(TODAY, 9)).adds)).toEqual({})
    // A baseline keeps the value days: a later day of the same week and period still adds no flag.
    const base = merge({ ...restarted, baseline: true }, fileOf({ [shift(TODAY, 9)]: value }), shift(TODAY, 9))
    expect(base.record.valueDays).toEqual(restarted.valueDays)
    expect(flags(merge(base.record, fileOf({ [shift(TODAY, 10)]: value }), shift(TODAY, 11)).adds)).toEqual({})
    // A queue file from before the value counts has none: its first value day in a period adds the flag.
    const old = cleanDialRecord({ series: 1, usedDays: [], usedOutsideDays: [] }, within(TODAY))
    expect(old.valueDays).toEqual([])
    expect(flags(merge(old, fileOf({ [TODAY]: value }), shift(TODAY, 1)).adds)).toEqual({
      [`${TODAY} dial_value_week_installations`]: 1, [`${TODAY} dial_value_28d_installations`]: 1 })
  })

  it('a record read back keeps only what a record holds, and a clock set back reopens no day', () => {
    const ahead = shift(TODAY, 2)
    expect(cleanDialRecord({ series: 3, baseline: true, closedThrough: ahead, PRIVATE_PROJECT_CANARY: 'x',
      sent: { [TODAY]: { dial_open_ok: 2, dial_not_a_name: 1, dial_used_installation_days: 2, dial_notice_answered_10m: 4 },
        [shift(TODAY, -40)]: { dial_open_ok: 1 }, PRIVATE_PROJECT_CANARY: { dial_open_ok: 1 } },
      earlierWaits: { [TODAY]: { dial_wait_none: 3, PRIVATE_PROJECT_CANARY: 1 }, [shift(TODAY, -40)]: { dial_wait_none: 1 } },
      usedDays: [TODAY, shift(TODAY, -40), 'PRIVATE_PROJECT_CANARY', TODAY, 5], usedOutsideDays: 'no',
      valueDays: [TODAY, TODAY, shift(TODAY, -40), 'PRIVATE_PROJECT_CANARY'],
      activeDays: [TODAY, TODAY, shift(TODAY, -40), 'PRIVATE_PROJECT_CANARY', 5], newDialDay: TODAY, gapDays: { active: ahead, connected: 'PRIVATE_PROJECT_CANARY', PRIVATE_PROJECT_CANARY: TODAY } }, within(TODAY)))
      .toEqual({ series: 3, baseline: true, closedThrough: ahead, sent: { [TODAY]: { dial_open_ok: 2 } },
        earlierWaits: { [TODAY]: { dial_wait_none: 3 } }, usedDays: [TODAY], usedOutsideDays: [], valueDays: [TODAY],
        activeDays: [TODAY], newDialDay: TODAY, gapDays: { active: ahead } })
    expect(cleanDialRecord(undefined, within(TODAY))).toEqual(freshDialRecord(false))
    expect(cleanDialRecord({ closedThrough: '2026-02-30', gapDays: 'PRIVATE_PROJECT_CANARY', series: 1.5 }, within(TODAY))).toEqual(freshDialRecord(false))
    // A new-dial day past the window, or not a day, is none.
    expect(cleanDialRecord({ newDialDay: shift(TODAY, -40) }, within(TODAY)).newDialDay).toBeNull()
    expect(cleanDialRecord({ newDialDay: 'PRIVATE_PROJECT_CANARY' }, within(TODAY)).newDialDay).toBeNull()
    // A queue file from before the active funnel has neither.
    expect(cleanDialRecord({ series: 1, usedDays: [] }, within(TODAY))).toMatchObject({ activeDays: [], newDialDay: null })
    expect(merge({ ...freshDialRecord(false), newDialDay: shift(TODAY, -40) }, fileOf({}), TODAY).record.newDialDay).toBeNull()
    const { record } = merge(freshDialRecord(false), fileOf({ [TODAY]: { dial_open_ok: 1 } }), shift(TODAY, 1))
    expect(merge(record, fileOf({ [TODAY]: { dial_open_ok: 4 } }), TODAY).adds).toEqual([])
  })
})

// The devices' own counts and file, then the gateway's merge: the day before a Monday that starts a week and a 28-day
// period, so a second day taken as used would add a return and both period flags.
describe('an answer on the dial whose wait is counted past UTC midnight', () => {
  const first = shift(TODAY, -1)
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'harness-dial-usage-'))
    vi.useFakeTimers()
    vi.setSystemTime(Date.parse(`${first}T23:59:50Z`))
  })
  afterEach(() => { vi.useRealTimers(); rmSync(dir, { recursive: true, force: true }) })

  const voice = (usage: DialUsage, since = Date.now()): void => usage.voiceEnded({ outcome: 'sent', agentId: 'a', since, spoken: since })
  /** Its agent closes the card, as the devices say it. */
  const closed = (usage: DialUsage): void => usage.waitEnded('k', 'answered')
  it.each<[string, string[], (usage: DialUsage) => void]>([
    ['a voice delivered before it, the card closed after it', [first], (usage) => {
      voice(usage)
      usage.turnStarted('a', true)
      vi.advanceTimersByTime(20_000)
      closed(usage)
    }],
    ['a tap before it, the card closed after it', [first], (usage) => {
      usage.used()
      usage.tapped('a')
      vi.advanceTimersByTime(20_000)
      closed(usage)
    }],
    ['a voice and the card\'s close before it, the turn\'s start after it', [first], (usage) => {
      vi.advanceTimersByTime(4_000)
      voice(usage)
      closed(usage)
      vi.advanceTimersByTime(7_000)
      usage.turnStarted('a', true)
    }],
    // An unplug before the send returned: no use on either day.
    ['a card closed and an unplug before it, the send\'s return after it', [], (usage) => {
      const since = Date.now()
      vi.advanceTimersByTime(4_000)
      closed(usage)
      usage.attached(false)
      vi.advanceTimersByTime(7_000)
      voice(usage, since)
      usage.turnStarted('a', true)
      usage.attached(true)
    }],
  ])('%s', (_, usedDays, play) => {
    const file = join(dir, DIAL_USAGE_FILE)
    const after = (ms: number, run: () => void) => { const timer = setTimeout(run, ms); return () => clearTimeout(timer) }
    const sink = new DialUsageFile({ file, now: Date.now, after, signedIn: () => true, hadDial: () => false, log: () => {} })
    const usage = createDialUsage({ sink, account: NO_ACCOUNT, guest: () => false, now: Date.now, after, describe: () => undefined,
      whenPlaced: (_, run) => run(), working: () => false,
      away: () => false, log: () => {}, skills: () => [] })
    usage.attached(true)
    usage.waitOpened('k', 'a', true)
    play(usage)
    // The second day's other waits: one answered elsewhere, one gone.
    vi.advanceTimersByTime(60_000)
    for (const [key, end] of [['k2', 'answered'], ['k3', 'gone']] as const) {
      usage.waitOpened(key, 'b')
      usage.waitEnded(key, end)
    }
    vi.advanceTimersByTime(20_000)
    usage.stop()
    sink.close()

    const { read } = readDialFile(file, within(TODAY))
    if (read.state !== 'ok') throw new Error(read.state)
    const { record, adds } = merge(freshDialRecord(false), read.file, shift(TODAY, 1))
    expect(totals(adds, /^dial_wait_/)).toEqual({ [`${TODAY} dial_wait_used_day_installation_days`]: 1,
      [`${TODAY} dial_wait_used_day_dial_under_30s`]: 1, [`${TODAY} dial_wait_used_day_elsewhere_under_30s`]: 1,
      [`${TODAY} dial_wait_used_day_none`]: 1 })
    // The waits alone: the second day is no day of use, no return, and starts no week or 28-day period.
    const secondDay = adds.filter(add => add.day === TODAY)
    expect(totals(secondDay, /^dial_(used|first_use|d\d+)_|outside_app/))
      .toEqual({ [`${TODAY} dial_connected_outside_app_installation_days`]: 1 })
    expect(record).toMatchObject({ usedDays, usedOutsideDays: usedDays })
    expect(merge(record, read.file, shift(TODAY, 1)).adds).toEqual([])
  })
})

// The devices' own counts and file, then the gateway's merge.
describe('a day\'s gaps, from what the dial did (#6012)', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'harness-dial-usage-'))
    vi.useFakeTimers()
    vi.setSystemTime(Date.parse(`${TODAY}T10:00:00Z`))
  })
  afterEach(() => { vi.useRealTimers(); rmSync(dir, { recursive: true, force: true }) })

  it.each<[string, (usage: DialUsage) => void]>([
    ['no hand and no notice', () => {}],
    ['hand use only', usage => usage.used()],
    ['a notice only', usage => usage.noticed('claude', 'shown', 'waiting')],
    ['two notices', usage => { usage.noticed('claude', 'shown', 'waiting'); usage.noticed('codex', 'shown', 'proceeding') }],
    ['hand use and a notice', usage => { usage.used(); usage.noticed('claude', 'shown', 'waiting') }],
  ])('%s: one gap each', (name, act) => {
    const path = join(dir, DIAL_USAGE_FILE)
    const after = (ms: number, run: () => void) => { const timer = setTimeout(run, ms); return () => clearTimeout(timer) }
    const file = new DialUsageFile({ file: path, now: Date.now, after, signedIn: () => true, hadDial: () => false, log: () => {} })
    const usage = createDialUsage({ sink: file, account: NO_ACCOUNT, guest: () => false, now: Date.now, after, describe: () => undefined,
      whenPlaced: (_, run) => run(), working: () => false,
      away: () => false, log: () => {}, skills: () => [] })
    usage.attached(true)
    act(usage)
    usage.stop()
    file.close()
    const { read } = readDialFile(path, within(TODAY))
    if (read.state !== 'ok') throw new Error(read.state)
    expect(totals(merge(freshDialRecord(false), read.file, TODAY).adds, /^dial_(active|connected)_/)).toEqual({
      [`${TODAY} dial_connected_installation_days`]: 1, [`${TODAY} dial_connected_gap_7plus_installation_days`]: 1,
      ...name === 'no hand and no notice' ? {} : {
        [`${TODAY} dial_active_installation_days`]: 1, [`${TODAY} dial_active_gap_7plus_installation_days`]: 1 } })
  })
})

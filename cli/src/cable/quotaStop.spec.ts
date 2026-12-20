import { describe, expect, it } from 'vitest'
import { ADDED_ROWS, AT_A, AT_C, AT_E, ISSUE_ROWS, NOT_A_STOP, QUOTA_CASES } from './__fixtures__/quotaStops.js'
import { inClock, timesSaid, isQuotaStop, QUOTA_TEXT_MAX, quotaLine, quotaStop } from './quotaStop.js'

const at7 = (): number => 420
const h24 = { h24: true, offsetMin: at7 }

describe('quotaStop', () => {
  it.each(QUOTA_CASES)('$engine: $text', ({ text, now, offsetMin, stop, line }) => {
    expect(quotaStop(text, now, () => offsetMin)).toEqual(stop)
    if (stop) expect(quotaLine(stop, now, { h24: true, offsetMin: () => offsetMin })).toBe(line)
  })

  it('every Codex row reads the same with its links dropped, as the core sends it', () => {
    for (const c of QUOTA_CASES.filter((c) => c.engine === 'codex')) {
      expect(quotaStop(c.text.replace(/\s*(?:visit\s+)?https?:\/\/\S+/gi, ''), c.now, at7), c.text).toEqual(c.stop)
    }
  })

  it('a 12-hour computer', () => {
    expect(quotaLine({ kind: 'session', resets: 1797237900000 }, AT_A, { h24: false, offsetMin: at7 }))
      .toBe('Usage limit reached · Resets 3:45 pm')
    expect(quotaLine({ kind: 'weekly', resets: 1797786000000 }, AT_A, { h24: false, offsetMin: at7 }))
      .toBe('Usage limit reached · Resets Mon 12:00 am')
  })

  it('a week or more ahead names the date', () => {
    expect(quotaLine({ kind: 'weekly', resets: 1797926400000 }, AT_A, h24)).toBe('Usage limit reached · Resets Dec 22 15:00')
  })

  it('each new kind has its own line, and credits never a reset', () => {
    const resets = 1797237900000
    expect(quotaLine({ kind: 'spend', resets }, AT_A, h24)).toBe('Spend cap reached · Resets 15:45')
    expect(quotaLine({ kind: 'monthly', resets }, AT_A, h24)).toBe('Monthly limit reached · Resets 15:45')
    expect(quotaLine({ kind: 'spend-limit', resets }, AT_A, h24)).toBe('Spend limit reached · Resets 15:45')
    expect(quotaLine({ kind: 'team', resets }, AT_A, h24)).toBe('Team budget reached · Resets 15:45')
    expect(quotaLine({ kind: 'credits', resets }, AT_A, h24)).toBe('Out of credits')
    // A model stop that lost its name still says what stopped it.
    expect(quotaLine({ kind: 'model' }, AT_A, h24)).toBe('Usage limit reached')
  })

  it('a time alone that has passed today is tomorrow for Claude Code', () => {
    // 3:45am at A (Mon 15:00 at UTC+7) is Tue 03:45 there.
    expect(quotaStop("You've hit your session limit · resets 3:45am", AT_A, at7))
      .toEqual({ kind: 'session', resets: AT_A + 12.75 * 3_600_000 })
    // A minute late still reads as today: the text was written as the minute turned.
    expect(quotaStop("You've hit your session limit · resets 2:59pm", AT_A, at7))
      .toEqual({ kind: 'session', resets: AT_A - 60_000 })
  })

  it("a weekday that is today and still ahead is today", () => {
    expect(quotaStop("You've hit your weekly limit · resets Mon 11pm", AT_A, at7))
      .toEqual({ kind: 'weekly', resets: AT_A + 8 * 3_600_000 })
  })

  // A text that names no year, stopped in the year's last week, resets in the next year.
  it("a month and day with no year, which this year's has passed, is next year's", () => {
    // 2026-12-28T08:00Z, Mon 15:00 at UTC+7: Jan 2 at 3pm there is 2027-01-02T08:00Z.
    expect(quotaStop("You've hit your weekly limit · resets Jan 2 at 3pm", Date.UTC(2026, 11, 28, 8, 0), at7))
      .toEqual({ kind: 'weekly', resets: Date.UTC(2027, 0, 2, 8, 0) })
  })

  // Claude Code 2.1.351 writes the year when the reset falls in the next one.
  it.each([
    ['weekly', 'at', 'Jan 2, 2027 at 2:55am (UTC)', { kind: 'weekly' }],
    ['weekly', 'a comma', 'Jan 2, 2027, 2:55am (UTC)', { kind: 'weekly' }],
    ['Opus', 'at', 'Jan 2, 2027 at 2:55am (UTC)', { kind: 'model', limit: 'Opus' }],
    ['Opus', 'a comma', 'Jan 2, 2027, 2:55am (UTC)', { kind: 'model', limit: 'Opus' }],
  ])('a %s reset with its year, then %s (#5661)', (name, _, when, stop) => {
    expect(quotaStop(`You've hit your ${name} limit · resets ${when}`, Date.UTC(2026, 11, 28), at7))
      .toEqual({ ...stop, resets: Date.UTC(2027, 0, 2, 2, 55) })
  })

  it('a date with a comma and no year takes the next year and a named zone as one with `at` does (#5661)', () => {
    expect(quotaStop("You've hit your weekly limit · resets Jan 2, 3pm", Date.UTC(2026, 11, 28, 8, 0), at7))
      .toEqual({ kind: 'weekly', resets: Date.UTC(2027, 0, 2, 8, 0) })
    expect(quotaStop("You've hit your weekly limit · resets Dec 23, 2:55am (America/New_York)", AT_E, at7))
      .toEqual({ kind: 'weekly', resets: Date.UTC(2026, 11, 23, 7, 55) })
  })

  // Each is near enough to its now that only the fault it names takes its time away.
  it.each<[string, string, number]>([
    ['a date that does not exist', 'Feb 30, 2:55am (UTC)', Date.UTC(2027, 1, 20)],
    ['an hour past 12', 'Dec 23, 13pm (UTC)', AT_E],
    ['a month in full', 'December 23, 2:55am (UTC)', AT_E],
    ['the day before the month', '23 Dec, 2:55am (UTC)', AT_E],
    ['a date more than 31 days ahead', 'Jan 23, 2:55am (UTC)', AT_E],
    ['a year too late', 'Jan 2, 2028 at 2:55am (UTC)', Date.UTC(2026, 11, 28)],
    ['a year gone', 'Jan 2, 2026 at 2:55am (UTC)', Date.UTC(2026, 11, 28)],
    ['an unknown zone', 'Dec 23, 2:55am (Mars/Base)', AT_E],
    ['words after the time', 'Dec 23, 2:55am (UTC) or later', AT_E],
    ['a sentence after the time it does not know', 'Dec 23, 2:55am (UTC). This may change.', AT_E],
    ['a sentence that only starts as the one it knows', 'Dec 23, 2:55am (UTC). Switch to another modelled date.', AT_E],
    ['brackets after the time it does not know', 'Dec 23, 2:55am (UTC) (estimated)', AT_E],
  ])('no reset from %s (#5661)', (_, when, now) => {
    expect(quotaStop(`You've hit your weekly limit · resets ${when}`, now, at7)).toEqual({ kind: 'weekly' })
  })

  it('a zone with daylight saving lands on its own offset', () => {
    // 2026-03-29T00:30Z, a Sunday: Paris moves from +1 to +2 at 01:00Z, so 3pm there is 13:00Z.
    const now = Date.UTC(2026, 2, 29, 0, 30)
    expect(quotaStop("You've hit your session limit · resets 3pm (Europe/Paris)", now, at7))
      .toEqual({ kind: 'session', resets: Date.UTC(2026, 2, 29, 13, 0) })
    // West of UTC: 3pm in New York in December is 20:00Z.
    expect(quotaStop("You've hit your session limit · resets 3pm (America/New_York)", AT_A, at7))
      .toEqual({ kind: 'session', resets: Date.UTC(2026, 11, 14, 20, 0) })
  })

  it('the computer\'s own offset by default', () => {
    const stop = quotaStop('You’ve hit your usage limit. Try again at Dec 14th, 2026 11:59 PM.', AT_A)
    const local = new Date(2026, 11, 14, 23, 59).getTime()
    expect(stop).toEqual(local >= AT_A - 60_000 ? { kind: 'usage', resets: local } : { kind: 'usage' })
  })

  it('a reset after a monthly or model limit is read as the docs show it', () => {
    // The docs' "· your session limit resets 3:45pm" after a spend limit; the reset is the window's, not the month's.
    expect(quotaStop("You've hit your monthly spend limit · your session limit resets 3:45pm", AT_A, at7))
      .toEqual({ kind: 'monthly', resets: 1797237900000 })
    expect(quotaStop('Fable 5 limit reached · resets 3:45pm', AT_A, at7))
      .toEqual({ kind: 'model', limit: 'Fable 5', resets: 1797237900000 })
  })

  it("an org's or a channel's limit is monthly only when the text says so", () => {
    // Built from the docs' forms with the month taken out, not copied from an account's text.
    for (const owner of ["org's", "channel's", 'org’s']) {
      for (const what of ['spend', 'usage']) {
        expect(quotaStop(`You've hit your ${owner} ${what} limit`, AT_A, at7), owner + what).toEqual({ kind: 'spend-limit' })
        expect(quotaStop(`You've hit your ${owner} monthly ${what} limit`, AT_A, at7), owner + what).toEqual({ kind: 'monthly' })
      }
    }
    expect(quotaStop("You've hit your individual monthly spend limit", AT_A, at7)).toEqual({ kind: 'monthly' })
    expect(quotaStop("You've hit your monthly usage limit", AT_A, at7)).toEqual({ kind: 'monthly' })
  })

  it('no reset it cannot trust', () => {
    expect(quotaStop('You’ve hit your usage limit. Try again at 1:36 PM.', AT_A, at7)).toEqual({ kind: 'usage' })
    expect(quotaStop("You've hit your session limit · resets 3:45pm (Mars/Base)", AT_A, at7)).toEqual({ kind: 'session' })
    expect(quotaStop('You’ve hit your usage limit. Try again at Jan 23rd, 2027 11:31 AM.', AT_A, at7)).toEqual({ kind: 'usage' })
    expect(quotaStop("You've hit your weekly limit · resets Feb 30 at 3pm", AT_A, at7)).toEqual({ kind: 'weekly' })
    expect(quotaStop("You've hit your weekly limit · resets Dec 1 at 3pm", AT_A, at7)).toEqual({ kind: 'weekly' })
    expect(quotaStop("You've hit your session limit · resets 13:45pm", AT_A, at7)).toEqual({ kind: 'session' })
    expect(quotaStop("You've hit your session limit · resets soon", AT_A, at7)).toEqual({ kind: 'session' })
    expect(quotaStop('You’ve hit your usage limit. Try again at 13:36 PM.', AT_C, at7)).toEqual({ kind: 'usage' })
  })

  it("Claude's limit names a model only when it is a model family, and a name it does not know is no stop", () => {
    expect(quotaStop("You've hit your Sonnet 4.5 limit · resets 3:45pm", AT_A, at7))
      .toEqual({ kind: 'model', limit: 'Sonnet 4.5', resets: 1797237900000 })
    // No sample of these two forms yet: each says what it is, so each reads as its kind, never as a model.
    expect(quotaStop("You've hit your spend limit", AT_A, at7)).toEqual({ kind: 'spend-limit' })
    expect(quotaStop("You've hit your monthly limit", AT_A, at7)).toEqual({ kind: 'monthly' })
    for (const name of ['daily', 'hourly', 'GPT-5', 'opus', 'Opus-ish', '<script>']) {
      expect(quotaStop(`You've hit your ${name} limit · resets 3pm`, AT_A, at7), name).toBeNull()
    }
  })

  it('a name it cannot keep is no model', () => {
    expect(quotaStop('You’ve hit your usage limit for <b>. Try again later.', AT_A, at7)).toEqual({ kind: 'usage' })
  })

  it('a text over QUOTA_TEXT_MAX is none', () => {
    // The padding is a part of its own after the reset, as the text's other parts are.
    const text = "You've hit your session limit · resets 3:45pm ·"
    expect(quotaStop(text.padEnd(QUOTA_TEXT_MAX + 1, ' x'), AT_A, at7)).toBeNull()
    expect(quotaStop(text.padEnd(QUOTA_TEXT_MAX, ' x'), AT_A, at7)).toEqual({ kind: 'session', resets: 1797237900000 })
  })

  it('isQuotaStop', () => {
    for (const c of QUOTA_CASES) if (c.stop) expect(isQuotaStop(c.stop), c.text).toBe(true)
    for (const bad of [
      { kind: 'monthly', limit: 'Opus' }, { kind: 'session', limit: 'Opus' }, { kind: 'model' }, { kind: 'model', limit: 'a<b' },
      { kind: 'model', limit: 7 }, { kind: 'usage', resets: 1.5 }, { kind: 'usage', resets: '1' }, { kind: 'usage', text: 'x' },
      { kind: 'hourly' }, { kind: 7 }, {}, null, [], 'usage', 1,
    ]) expect(isQuotaStop(bad), JSON.stringify(bad)).toBe(false)
  })

  it("the fixtures hold every row of the issue's table and each added text", () => {
    expect(new Set(QUOTA_CASES.map((c) => c.row))).toEqual(new Set([...ISSUE_ROWS, ...ADDED_ROWS, NOT_A_STOP]))
    for (const row of ADDED_ROWS) expect(QUOTA_CASES.some((c) => c.row === row && c.stop), row).toBe(true)
  })
})

describe('a row of another computer, in this one\'s clock (#5661)', () => {
  const NOW = Date.UTC(2026, 11, 20, 5, 0), AT = Date.UTC(2026, 11, 20, 8, 45)
  const utc = { h24: false, offsetMin: () => 0 }, hanoi = { h24: true, offsetMin: () => 420 }

  it.each<[string, string, number[], string]>([
    ['the line of a limit', 'Work hit its limit (resets 8:45 am)', [AT], 'Work hit its limit (resets 15:45)'],
    ['a label', 'Wait till 8:45 am', [AT], 'Wait till 15:45'],
    ['two times, each once', '8:45 am · 3:45 pm', [AT, AT + 7 * 3_600_000], '15:45 · 22:45'],
    ['another day there', 'Resets Mon 8:45 pm', [AT + 36 * 3_600_000], 'Resets Tue 03:45'],
    ['no time of its own', 'Out of credits', [AT], 'Out of credits'],
    ['the end of a longer time', 'at 18:45 am', [AT], 'at 18:45 am'],
  ])('%s', (_, text, moments, want) => {
    expect(inClock(text, timesSaid(moments, NOW, utc), NOW, hanoi)).toBe(want)
  })

  it('with no times it is as it was told', () => {
    expect(inClock('Resets 8:45 am', timesSaid([undefined], NOW, utc), NOW, hanoi)).toBe('Resets 8:45 am')
  })
})

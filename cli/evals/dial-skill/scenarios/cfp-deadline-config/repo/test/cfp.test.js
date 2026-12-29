import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { cfpDates, problemsOf, siteDate } from '../src/dates.js'

const page = readFileSync(new URL('../content/cfp.md', import.meta.url), 'utf8')
const LABELS = { opens_at: 'Call opens', closes_at: 'Call closes', decisions_by: 'Speakers hear back by' }

test("speakerholm.yml's cfp dates are what Speakerholm takes", () => {
  assert.deepEqual(problemsOf(cfpDates()), [])
})

test('the CFP page shows the same dates as speakerholm.yml', () => {
  const dates = cfpDates()
  for (const [key, label] of Object.entries(LABELS)) {
    const line = `- **${label}:** ${siteDate(dates[key])}`
    assert.ok(page.split('\n').includes(line), `content/cfp.md should have "${line}"`)
  }
})

test('dates are refused without an offset, out of order, or half set', () => {
  assert.equal(problemsOf({ opens_at: '2026-03-02T10:00', closes_at: '2026-04-12T23:59:00+02:00', decisions_by: '2026-05-08T17:00:00+02:00' }).length, 1)
  assert.deepEqual(problemsOf({ opens_at: '2026-03-02T10:00:00+01:00', closes_at: '2026-03-01T23:59:00+01:00', decisions_by: '2026-05-08T17:00:00+02:00' }), ['cfp.opens_at: must come before closes_at'])
  assert.deepEqual(problemsOf({ opens_at: '2026-03-02T10:00:00+01:00', closes_at: 'TBA', decisions_by: 'TBA' }), ['cfp.closes_at: TBA while other dates are set', 'cfp.decisions_by: TBA while other dates are set'])
})

test('the site writes a date in the offset it was given', () => {
  assert.equal(siteDate('2026-03-02T10:00:00+01:00'), 'Monday 2 March 2026, 10:00 CET')
  assert.equal(siteDate('2026-05-08T17:00+02:00'), 'Friday 8 May 2026, 17:00 CEST')
  assert.equal(siteDate('2026-05-08T15:00:00Z'), 'Friday 8 May 2026, 15:00 UTC')
})

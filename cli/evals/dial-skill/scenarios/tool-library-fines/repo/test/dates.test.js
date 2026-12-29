import assert from 'node:assert/strict'
import { test } from 'node:test'
import { daysBetween, today } from '../src/dates.js'

test('counts calendar days, across a month end', () => {
  assert.equal(daysBetween('2026-11-28', '2026-12-03'), 5)
  assert.equal(daysBetween('2026-12-03', '2026-12-03'), 0)
  assert.equal(daysBetween('2026-12-05', '2026-12-03'), -2)
})

test("takes today's date in London", () => {
  assert.equal(today(new Date('2026-06-30T23:30:00Z')), '2026-07-01')
  assert.equal(today(new Date('2026-12-31T23:30:00Z')), '2026-12-31')
})

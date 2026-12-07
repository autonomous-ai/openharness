'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { daysUntil, parseBestBefore, shortDate } = require('../src/dates')

// Reported by the Saturday team: milk best before 3 December was on the use-first list as 12 March.
test("reads Pantrywold's best-before dates day first", () => {
  assert.equal(parseBestBefore('03/12/2026'), '2026-12-03')
})

test('reads an item with no best-before date as none', () => {
  assert.equal(parseBestBefore(null), null)
})

test('counts whole days to a date, 0 for today', () => {
  const now = new Date('2026-12-04T16:20:00Z')
  assert.equal(daysUntil('2026-12-04', now), 0)
  assert.equal(daysUntil('2026-12-11', now), 7)
  assert.equal(daysUntil('2026-12-01', now), -3)
})

test('prints a date short', () => {
  assert.equal(shortDate('2026-12-09'), '9 Dec')
})

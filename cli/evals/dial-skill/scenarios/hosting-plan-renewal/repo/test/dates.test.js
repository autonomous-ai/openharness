import assert from 'node:assert/strict'
import { test } from 'node:test'
import { daysUntil, formatExpiry } from '../src/dates.js'

test('prints an expiry in the month Hostcarrow sends', () => {
  assert.equal(formatExpiry('2027-02-03'), '3 Feb 2027')
  assert.equal(formatExpiry('2027-01-19'), '19 Jan 2027')
})

test('counts the days to an expiry', () => {
  assert.equal(daysUntil('2027-01-19', new Date(Date.UTC(2027, 0, 9))), 10)
})

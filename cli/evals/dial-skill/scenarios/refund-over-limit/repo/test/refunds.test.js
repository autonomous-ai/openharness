import assert from 'node:assert/strict'
import { test } from 'node:test'
import { daysBefore, refundDue } from '../src/refunds.js'

test('counts the days from the cancellation to the start', () => {
  assert.equal(daysBefore('2026-12-10', '2027-01-14'), 35)
  assert.equal(daysBefore('2027-01-07', '2027-01-14'), 7)
})

test('gives all of it 14 days or more before, half from 7 to 13 days, nothing after', () => {
  assert.deepEqual(refundDue(285, '2026-12-31', '2027-01-14'), { pence: 28500, rule: 'full', days: 14 })
  assert.deepEqual(refundDue(285, '2027-01-01', '2027-01-14'), { pence: 14250, rule: 'half', days: 13 })
  assert.deepEqual(refundDue(285, '2027-01-08', '2027-01-14'), { pence: 0, rule: 'none', days: 6 })
})

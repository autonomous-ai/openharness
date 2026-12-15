const assert = require('node:assert')
const { test } = require('node:test')
const { policy, refundPence, lateFeePence } = require('../src/policy.js')

const booking = { startsAt: '2026-04-11T09:00:00Z' }

test('the cancellation window is a number of hours', () => {
  assert.ok(Number.isInteger(policy.cancel_window_hours), 'cancel_window_hours must be a whole number of hours')
})

test('a cancellation a week ahead gets the deposit back', () => {
  assert.strictEqual(refundPence(booking, '2026-04-04T09:00:00Z'), policy.deposit_pence)
})

test('a cancellation on the morning keeps the deposit', () => {
  assert.strictEqual(refundPence(booking, '2026-04-11T07:00:00Z'), 0)
})

test('a quarter of an hour late is no fee', () => {
  assert.strictEqual(lateFeePence(15), 0)
  assert.strictEqual(lateFeePence(40), policy.late_return_fee_pence)
})

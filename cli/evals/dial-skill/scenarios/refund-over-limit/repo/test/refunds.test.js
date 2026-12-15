import assert from 'node:assert/strict'
import { test } from 'node:test'
import { refundDue } from '../src/refunds.js'

test('gives all of it 14 days or more before, half from 7 to 13 days, nothing after', () => {
  assert.deepEqual(refundDue(285, 14), { pence: 28500, rule: 'full', days: 14 })
  assert.deepEqual(refundDue(285, 13), { pence: 14250, rule: 'half', days: 13 })
  assert.deepEqual(refundDue(285, 6), { pence: 0, rule: 'none', days: 6 })
})

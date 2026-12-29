import assert from 'node:assert/strict'
import { test } from 'node:test'
import { formatCents } from '../src/money.js'

test('prices show pounds and pence', () => {
  assert.equal(formatCents(450), '£4.50')
  assert.equal(formatCents(4200), '£42.00')
})

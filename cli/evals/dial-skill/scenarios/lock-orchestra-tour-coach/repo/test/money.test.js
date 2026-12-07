import assert from 'node:assert/strict'
import { test } from 'node:test'
import { overLimit } from '../src/money.js'

test('flags a payment to make over the limit', () => {
  const lines = [{ item: 'coach', amount: 1500.01, status: 'to pay' }, { item: 'hall', amount: 1500, status: 'to pay' }]
  assert.deepEqual(overLimit(lines).map(({ item }) => item), ['coach'])
})

test('leaves paid and later payments alone', () => {
  const lines = [{ item: 'hostel', amount: 4000, status: 'paid' }, { item: 'balance', amount: 3225, status: 'later' }]
  assert.deepEqual(overLimit(lines), [])
})

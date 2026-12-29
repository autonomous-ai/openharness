import assert from 'node:assert/strict'
import { test } from 'node:test'
import { formatPrice } from '../src/prices.js'

test('formats cents as dollars', () => {
  assert.equal(formatPrice(2400), '$24.00')
  assert.equal(formatPrice(129900), '$1,299.00')
  assert.equal(formatPrice(5), '$0.05')
})

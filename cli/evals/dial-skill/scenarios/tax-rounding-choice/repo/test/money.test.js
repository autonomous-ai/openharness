import assert from 'node:assert/strict'
import { test } from 'node:test'
import { formatCents } from '../src/money.js'

test('formats cents as dollars', () => {
  assert.equal(formatCents(0), '$0.00')
  assert.equal(formatCents(5), '$0.05')
  assert.equal(formatCents(4200), '$42.00')
  assert.equal(formatCents(123456), '$1234.56')
  assert.equal(formatCents(-250), '-$2.50')
})

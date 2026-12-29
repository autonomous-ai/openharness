import assert from 'node:assert/strict'
import { test } from 'node:test'
import { familyPrice } from '../src/prices.js'

test('one child pays the full price of the level', () => {
  assert.equal(familyPrice({ beginner: 84, steady: 90, siblingOff: 20 }, 'steady', 1), 90)
})

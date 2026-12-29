import assert from 'node:assert/strict'
import { test } from 'node:test'
import { blockPrice } from '../src/prices.js'

test('a block of 5 is 5% off', () => {
  assert.equal(blockPrice(5), 180.5)
  assert.equal(blockPrice(1), 38)
})

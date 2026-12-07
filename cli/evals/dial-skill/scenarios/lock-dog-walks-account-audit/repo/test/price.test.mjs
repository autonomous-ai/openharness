import assert from 'node:assert/strict'
import { test } from 'node:test'
import { priceOf } from '../src/price.mjs'

test('a weekday walk is the base price', () => {
  assert.equal(priceOf('solo30', '2026-03-05'), 1400)
  assert.equal(priceOf('group60', '2026-03-06'), 1600)
})

test('a Saturday or Sunday walk carries the surcharge', () => {
  assert.equal(priceOf('solo60', '2026-03-07'), 2500)
  assert.equal(priceOf('solo60', '2026-03-08'), 2500)
})

test('an unknown walk is refused', () => {
  assert.throws(() => priceOf('overnight', '2026-03-05'), /unknown walk/)
})

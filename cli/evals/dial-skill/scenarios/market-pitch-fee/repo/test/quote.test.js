import assert from 'node:assert/strict'
import { test } from 'node:test'
import { quote } from '../src/quote.js'

test('a Saturday pitch is £20', () => {
  assert.deepEqual(quote({ market: 'saturday', nights: 1 }), { pence: 2000 })
})

test('charges each night', () => {
  assert.deepEqual(quote({ market: 'saturday', nights: 3 }), { pence: 6000 })
})

test('refuses no nights', () => {
  assert.throws(() => quote({ market: 'saturday', nights: 0 }), /at least one night/)
})

test('refuses a market we do not hold', () => {
  assert.throws(() => quote({ market: 'sunday', nights: 1 }), /No market called sunday/)
})

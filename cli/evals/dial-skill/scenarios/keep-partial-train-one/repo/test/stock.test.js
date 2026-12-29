const assert = require('node:assert/strict')
const { test } = require('node:test')
const { toShop } = require('../src/stock')

const rope = { sku: 'RP-60', name: 'Rope 9.8 mm, 60 m', category: 'ropes', quantity: 12 }

test('says in stock, low or sold out', () => {
  const states = [12, 4, 3, 1, 0].map((quantity) => toShop([{ ...rope, quantity }])[0].state)
  assert.deepEqual(states, ['in stock', 'in stock', 'low', 'low', 'sold out'])
})

test('gives the shop the sku and the name, not the count', () => {
  assert.deepEqual(toShop([rope]), [{ sku: 'RP-60', name: 'Rope 9.8 mm, 60 m', state: 'in stock' }])
})

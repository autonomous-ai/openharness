import assert from 'node:assert/strict'
import { test } from 'node:test'
import { addItem, createCart, totals } from '../src/cart.js'

test('a small order pays shipping by weight', () => {
  const cart = addItem(createCart(), 'QV-SPL-1K', 2)
  assert.deepEqual(totals(cart), { items: 1240, shipping: 390, total: 1630 })
})

test('adding the same bag again raises its quantity', () => {
  const cart = addItem(addItem(createCart(), 'QV-RYE-1K'), 'QV-RYE-1K', 2)
  assert.deepEqual(cart.lines, [{ sku: 'QV-RYE-1K', quantity: 3 }])
})

test('shipping is free from £60 of flour', () => {
  const cart = addItem(createCart(), 'QV-WHL-16K', 2)
  assert.equal(totals(cart).shipping, 0)
})

test('an unknown product is refused', () => {
  assert.throws(() => addItem(createCart(), 'QV-OAT-1K'), /no product QV-OAT-1K/)
})

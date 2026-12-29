// The checkout suite: a customer's whole order, from an empty cart to the total they pay.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CATALOG } from '../src/catalog.js'
import { addItem, createCart, FREE_FROM_CENTS, totals } from '../src/cart.js'
import { formatCents } from '../src/money.js'

test('every product can be bought on its own', () => {
  for (const { sku, cents } of CATALOG) {
    const { items, total } = totals(addItem(createCart(), sku))
    assert.equal(items, cents)
    assert.ok(total > items, `${sku} pays shipping`)
  }
})

test('a baker restocking pays no shipping and sees the total in pounds', () => {
  const cart = createCart()
  addItem(cart, 'QV-WHL-16K')
  addItem(cart, 'QV-SPL-1K', 3)
  const { items, shipping, total } = totals(cart)
  assert.ok(items >= FREE_FROM_CENTS)
  assert.equal(shipping, 0)
  assert.equal(formatCents(total), '£60.60')
})

test('an order over 32 kg is refused before payment', () => {
  const cart = addItem(createCart(), 'QV-WHL-16K', 3)
  assert.throws(() => totals(cart), /split the order/)
})

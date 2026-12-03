import assert from 'node:assert/strict'
import { test } from 'node:test'
import { addToCart } from '../src/cart/add-item.js'
import { completeOrder } from '../src/checkout/complete.js'
import { refundOrder } from '../src/checkout/refund.js'
import { qm } from '../src/lib/analytics.js'
import SCORES from './scores.json' with { type: 'json' }

const USER = 'usr_4be1c07a9d2f'
const last = () => qm.pending().at(-1)

test('a score goes in the cart once', () => {
  const once = addToCart({ items: [] }, SCORES[0], USER)
  assert.equal(addToCart(once, SCORES[0], USER), once)
  assert.equal(qm.pending().filter((message) => message.event === 'Item Added').length, 1)
})

test('a coupon takes its percentage off, rounded down to the cent', () => {
  const cart = addToCart(addToCart({ items: [] }, SCORES[2], USER), SCORES[3], USER)
  const order = completeOrder(cart, USER, { couponPercent: 15 })
  assert.equal(order.totalCents, 750 - 112)
  assert.deepEqual([last().event, last().properties.orderId], ['Order Completed', order.id])
  assert.throws(() => completeOrder({ items: [] }, USER), /the cart is empty/)
})

test('a refund within 30 days goes through, a later one goes to support', () => {
  const order = { id: 'ord_7d01aa3c', userId: USER, totalCents: 650 }
  const refund = refundOrder(order, { reason: 'wrong-edition', paidAt: '2026-11-20T10:00:00Z', now: new Date('2026-11-30T10:00:00Z') })
  assert.deepEqual(refund, { orderId: order.id, amountCents: 650, reason: 'wrong-edition' })
  assert.deepEqual([last().event, last().properties.amountCents], ['Order Refunded', 650])
  assert.throws(() => refundOrder(order, { reason: 'duplicate', paidAt: '2026-09-01T10:00:00Z', now: new Date('2026-11-30T10:00:00Z') }), /refund window/)
})

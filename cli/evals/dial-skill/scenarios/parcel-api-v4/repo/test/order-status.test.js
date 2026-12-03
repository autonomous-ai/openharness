import assert from 'node:assert/strict'
import { test } from 'node:test'
import { orderStatusHtml } from '../src/pages/order-status.js'
import { paidOrder, shippedOrder } from './helpers.js'

test('shows the status, the date and the tracking link', () => {
  const html = orderStatusHtml(shippedOrder())
  assert.match(html, /<p class="status">On its way<\/p>/)
  assert.match(html, /Expected Tuesday 8 December/)
  assert.match(html, /<a href="https:\/\/track\.parcelbrae\.com\/PB4185509214">Track PB4185509214<\/a>/)
})

test('shows no date once delivered', () => {
  const order = shippedOrder()
  order.shipment.status = 'delivered'
  assert.doesNotMatch(orderStatusHtml(order), /Expected/)
})

test('says the order is being packed before its label', () => {
  assert.match(orderStatusHtml(paidOrder()), /We are packing your order/)
})

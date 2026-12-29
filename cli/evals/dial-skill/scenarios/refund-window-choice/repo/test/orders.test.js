import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createOrderStore } from '../src/orders.js'
import { deliveredOrder } from './helpers.js'

test('updates an order in place', () => {
  const store = createOrderStore([deliveredOrder()])
  store.update('TF-3051', { status: 'refunded' })
  assert.equal(store.get('TF-3051').status, 'refunded')
})

test('keeps its own copy of the orders it starts with', () => {
  const order = deliveredOrder()
  createOrderStore([order]).update('TF-3051', { status: 'refunded' })
  assert.equal(order.status, 'delivered')
})

test('refuses to update an order it does not have', () => {
  assert.throws(() => createOrderStore().update('TF-9999', {}), /no order TF-9999/)
})

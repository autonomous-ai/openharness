import assert from 'node:assert/strict'
import { test } from 'node:test'
import { appWith, deliveredOrder, paidOrder, recorded, replying } from './helpers.js'

test('shows an order with its items and total', async () => {
  const { app } = appWith([deliveredOrder()])
  const page = await app.handle({ method: 'GET', path: '/orders/TF-3051' })
  assert.equal(page.status, 200)
  assert.match(page.body, /Delivered on November 27/)
  assert.match(page.body, /2 × Linen apron, rust <span>\$64\.00<\/span>/)
  assert.match(page.body, /Total \$64\.00/)
})

test('offers to cancel a paid order, and not one that has shipped', async () => {
  const { app } = appWith([paidOrder(), { ...paidOrder(), ref: 'TF-3063', status: 'shipped' }])
  assert.match((await app.handle({ method: 'GET', path: '/orders/TF-3062' })).body, /action="\/orders\/TF-3062\/cancel"/)
  assert.doesNotMatch((await app.handle({ method: 'GET', path: '/orders/TF-3063' })).body, /<form/)
})

test('cancels a paid order through Rillstock and goes back to its page', async () => {
  const send = replying({ status: 200, body: recorded('order-cancelled.json') })
  const { app, store } = appWith([paidOrder()], send)
  const reply = await app.handle({ method: 'POST', path: '/orders/TF-3062/cancel', body: {} })
  assert.deepEqual(reply, { status: 303, headers: { location: '/orders/TF-3062' } })
  assert.deepEqual(send.sent.map(({ method, path }) => `${method} ${path}`), ['POST /orders/rord_Ks8vQ2nLw4TbYe/cancel'])
  assert.equal(store.get('TF-3062').status, 'cancelled')
})

test('does not cancel a delivered order, nor ask Rillstock to', async () => {
  const { app, send } = appWith([deliveredOrder()])
  assert.equal((await app.handle({ method: 'POST', path: '/orders/TF-3051/cancel', body: {} })).status, 409)
  assert.deepEqual(send.sent, [])
})

test('answers 502 when Rillstock refuses, and leaves the order as it was', async () => {
  const send = replying({ status: 409, body: { error: { code: 'order_already_shipped', message: 'The order has shipped.' } } })
  const { app, store } = appWith([paidOrder()], send)
  const reply = await app.handle({ method: 'POST', path: '/orders/TF-3062/cancel', body: {} })
  assert.deepEqual(reply, { status: 502, body: { error: 'Rillstock answered 409 order_already_shipped' } })
  assert.equal(store.get('TF-3062').status, 'paid')
})

test('answers 404 for an order it does not have', async () => {
  const { app } = appWith([])
  assert.equal((await app.handle({ method: 'GET', path: '/orders/TF-9999' })).status, 404)
})

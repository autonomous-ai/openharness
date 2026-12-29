import assert from 'node:assert/strict'
import { test } from 'node:test'
import { handleHookfernDelivery } from '../src/hookfern/webhook.js'
import { createOrderStore } from '../src/orders.js'
import { loadDelivery, signedDelivery, SIGNING_SECRET } from './helpers.js'

const deliver = (delivery, store = createOrderStore()) =>
  handleHookfernDelivery(delivery, { store, secret: SIGNING_SECRET, now: delivery.receivedAt })

test('answers the endpoint ping', async () => {
  assert.deepEqual(await deliver(loadDelivery('endpoint-ping.json')), { status: 200, body: { ok: true } })
})

test('refuses a delivery whose signature does not match', async () => {
  const delivery = loadDelivery('endpoint-ping.json')
  const reply = await deliver({ ...delivery, body: delivery.body.replace('false', 'true') })
  assert.equal(reply.status, 400)
})

test('takes an event type it does not act on, so Hookfern stops retrying it', async () => {
  const reply = await deliver(signedDelivery({ id: 'evt_01KC9M2D7H', type: 'customer.updated', created: 1795874000 }))
  assert.deepEqual(reply, { status: 204 })
})

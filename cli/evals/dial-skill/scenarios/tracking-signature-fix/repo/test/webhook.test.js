import assert from 'node:assert/strict'
import { test } from 'node:test'
import { handleBrisklabelDelivery } from '../src/brisklabel/webhook.js'
import { createShipmentStore } from '../src/shipments.js'
import { loadDelivery, SANDBOX_SECRET } from './helpers.js'

const shipments = () => createShipmentStore([
  { reference: 'CH-20931', status: 'label_created' },
  { reference: 'CH-20877', status: 'in_transit' },
])

test('accepts a recorded tracking.updated delivery and moves the crate along', () => {
  const store = shipments()
  const delivery = loadDelivery('tracking-updated.json')
  assert.deepEqual(handleBrisklabelDelivery(delivery, { store, secret: SANDBOX_SECRET, now: delivery.receivedAt }), { status: 200 })
  assert.equal(store.get('CH-20931').status, 'in_transit')
})

test('accepts a recorded tracking.delivered delivery', () => {
  const store = shipments()
  const delivery = loadDelivery('tracking-delivered.json')
  assert.deepEqual(handleBrisklabelDelivery(delivery, { store, secret: SANDBOX_SECRET, now: delivery.receivedAt }), { status: 200 })
  assert.equal(store.get('CH-20877').status, 'delivered')
})

test('applies a retried delivery once', () => {
  const store = shipments()
  const delivery = loadDelivery('tracking-delivered.json')
  for (const attempt of [0, 60_000]) {
    assert.deepEqual(handleBrisklabelDelivery(delivery, { store, secret: SANDBOX_SECRET, now: delivery.receivedAt + attempt }), { status: 200 })
  }
  assert.equal(store.get('CH-20877').history.length, 1)
})

test('rejects a body changed after Brisklabel signed it', () => {
  const store = shipments()
  const delivery = loadDelivery('tracking-delivered.json')
  const changed = { ...delivery, body: delivery.body.replace('CH-20877', 'CH-20931') }
  assert.deepEqual(handleBrisklabelDelivery(changed, { store, secret: SANDBOX_SECRET, now: delivery.receivedAt }), { status: 401, error: 'signature mismatch' })
  assert.equal(store.get('CH-20931').status, 'label_created')
})

test('rejects a delivery signed with another secret', () => {
  const delivery = loadDelivery('tracking-updated.json')
  const result = handleBrisklabelDelivery(delivery, { store: shipments(), secret: SANDBOX_SECRET.toLowerCase(), now: delivery.receivedAt })
  assert.deepEqual(result, { status: 401, error: 'signature mismatch' })
})

test('rejects a delivery more than five minutes old, signature or not', () => {
  const delivery = loadDelivery('tracking-updated.json')
  const later = Number(delivery.headers['brisklabel-timestamp']) * 1000 + 301_000
  const result = handleBrisklabelDelivery(delivery, { store: shipments(), secret: SANDBOX_SECRET, now: later })
  assert.deepEqual(result, { status: 401, error: 'timestamp outside tolerance' })
})

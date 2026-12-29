import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createOrderStore } from '../src/orders.js'
import { handleShipmentEvent } from '../src/shipping/webhook.js'
import { recorded, shippedOrder } from './helpers.js'

const EVENT = 'v3/shipment-updated-event.json'

test('moves the order with that tracking number to the shipment status', () => {
  const orders = createOrderStore([shippedOrder()])
  assert.deepEqual(handleShipmentEvent({ orders }, recorded(EVENT)), { handled: true, ref: 'TC-2041' })
  const { shipment } = orders.get('TC-2041')
  assert.equal(shipment.status, 'out_for_delivery')
  assert.equal(shipment.eta, '2026-12-09')
})

test('leaves alone a parcel with no order', () => {
  const orders = createOrderStore([])
  assert.deepEqual(handleShipmentEvent({ orders }, recorded(EVENT)), { handled: false })
})

test('ignores other events', () => {
  const orders = createOrderStore([shippedOrder()])
  assert.deepEqual(handleShipmentEvent({ orders }, { ...recorded(EVENT), type: 'label.voided' }), { handled: false })
  assert.equal(orders.get('TC-2041').shipment.status, 'in_transit')
})

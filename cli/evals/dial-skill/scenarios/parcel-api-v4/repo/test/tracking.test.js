import assert from 'node:assert/strict'
import { test } from 'node:test'
import { refreshTracking } from '../src/shipping/tracking.js'
import { shippedOrder, shopWith } from './helpers.js'

test("takes the shipment's later date and says it is delayed", async () => {
  const shop = shopWith([shippedOrder()])
  const { order, delayed } = await refreshTracking(shop, 'TC-2041')
  assert.equal(order.shipment.status, 'in_transit')
  assert.equal(order.shipment.eta, '2026-12-09')
  assert.equal(order.shipment.tracking_no, 'PB4185509214')
  assert.equal(delayed, true)
})

test('is not delayed when the date holds', async () => {
  const kept = shippedOrder()
  kept.shipment.eta = '2026-12-09'
  const { delayed } = await refreshTracking(shopWith([kept]), 'TC-2041')
  assert.equal(delayed, false)
})

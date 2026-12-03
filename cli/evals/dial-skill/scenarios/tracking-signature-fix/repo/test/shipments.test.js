import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createShipmentStore } from '../src/shipments.js'

test('keeps each status a carrier reports, the last one on top', () => {
  const store = createShipmentStore([{ reference: 'CH-20540', status: 'label_created' }])
  store.applyTracking('evt_a', { reference: 'CH-20540', status: 'in_transit', detail: 'Picked up', occurredAt: '2026-11-02T16:04:00Z' })
  store.applyTracking('evt_b', { reference: 'CH-20540', status: 'out_for_delivery', detail: 'On vehicle', occurredAt: '2026-11-04T07:51:00Z' })
  assert.equal(store.get('CH-20540').status, 'out_for_delivery')
  assert.deepEqual(store.get('CH-20540').history.map(({ status }) => status), ['in_transit', 'out_for_delivery'])
})

test('skips a crate this service never shipped', () => {
  const store = createShipmentStore()
  store.applyTracking('evt_c', { reference: 'CH-19002', status: 'delivered', detail: 'Delivered', occurredAt: '2026-11-03T12:00:00Z' })
  assert.equal(store.get('CH-19002'), undefined)
})

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { shipmentsCsv } from '../src/reports/shipments-csv.js'
import { buyLabel } from '../src/shipping/labels.js'
import { paidOrder, shippedOrder, shopWith } from './helpers.js'

test('one row per shipped order, an empty date before the first scan', async () => {
  const shop = shopWith([paidOrder(), shippedOrder()])
  await buyLabel(shop, 'TC-2050')
  assert.equal(shipmentsCsv(shop.orders.all()), [
    'order,status,tracking number,delivery date',
    'TC-2050,label_created,PB4185520937,',
    'TC-2041,in_transit,PB4185509214,2026-12-08',
    '',
  ].join('\n'))
})

test('leaves out orders with no shipment', () => {
  assert.equal(shipmentsCsv([paidOrder()]), 'order,status,tracking number,delivery date\n')
})

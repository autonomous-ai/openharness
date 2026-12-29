import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buyLabel } from '../src/shipping/labels.js'
import { paidOrder, shippedOrder, shopWith } from './helpers.js'

test('buys a label for a paid order and keeps its shipment', async () => {
  const shop = shopWith([paidOrder()])
  const order = await buyLabel(shop, 'TC-2050')
  assert.equal(order.status, 'label_bought')
  assert.deepEqual(order.shipment, {
    id: 'pbs_Rk7vT2qLx9Wm',
    status: 'label_created',
    tracking_no: 'PB4185520937',
    eta: null,
    label_url: 'https://files.parcelbrae.com/labels/pbs_Rk7vT2qLx9Wm.pdf',
  })
  assert.deepEqual(shop.send.sent[0].body.parcel, { weight_g: 640 })
})

test('buys no label for an order already shipped', async () => {
  const shop = shopWith([shippedOrder()])
  await assert.rejects(buyLabel(shop, 'TC-2041'), /not paid/)
  assert.equal(shop.send.sent.length, 0)
})

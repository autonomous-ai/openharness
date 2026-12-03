import assert from 'node:assert/strict'
import { test } from 'node:test'
import { orderTotal, payOrder } from '../src/checkout.js'

const order = {
  id: 'SB-10482',
  cardToken: 'kcard_7f3a91d2',
  lines: [
    { sku: 'beans-hollow-ridge-340g', price: 1850, quantity: 2 },
    { sku: 'filter-papers-100', price: 690, quantity: 1 },
  ],
}

test('totals an order in cents', () => {
  assert.equal(orderTotal(order.lines), 4390)
})

test('charges the order to the Sloeburrow merchant account', async () => {
  const calls = []
  const fetch = async (url, init) => {
    calls.push({ url, init })
    return { ok: true, status: 200, json: async () => ({ id: 'KC-31882', status: 'succeeded' }) }
  }
  const charge = await payOrder(order, { apiKey: 'test-key', fetch })
  assert.equal(charge.status, 'succeeded')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://api.knurlpay.com/v1/charges')
  assert.equal(calls[0].init.headers['knurlpay-merchant'], 'sloeburrow')
  assert.deepEqual(JSON.parse(calls[0].init.body), { amount: 4390, currency: 'usd', card_token: 'kcard_7f3a91d2', reference: 'SB-10482' })
})

test('names the Knurlpay error when a charge is declined', async () => {
  const fetch = async () => ({ ok: false, status: 402, json: async () => ({ error: { message: 'card declined' } }) })
  await assert.rejects(payOrder(order, { apiKey: 'test-key', fetch }), /Knurlpay 402: card declined/)
})

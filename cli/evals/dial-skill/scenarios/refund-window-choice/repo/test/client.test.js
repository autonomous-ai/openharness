import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRillstockClient, RillstockError } from '../src/rillstock/client.js'
import { recorded, replying } from './helpers.js'

test('sends the key and the API version our notes describe', async () => {
  const send = replying({ status: 200, body: recorded('order-cancelled.json') })
  await createRillstockClient({ apiKey: 'sandbox-key', send }).cancelOrder('rord_Ks8vQ2nLw4TbYe')
  assert.deepEqual(send.sent, [{
    method: 'POST', path: '/orders/rord_Ks8vQ2nLw4TbYe/cancel', headers: { authorization: 'Bearer sandbox-key', 'rillstock-version': '2026-06-01' }, body: {},
  }])
})

test("turns an error answer into a RillstockError with Rillstock's code", async () => {
  const send = replying({ status: 422, body: recorded('refund-window-closed.json') })
  const client = createRillstockClient({ apiKey: 'sandbox-key', send })
  await assert.rejects(client.request('POST', '/orders/rord_f46gxMmMQ15qnK/refunds', {}), (error) => {
    assert.ok(error instanceof RillstockError)
    assert.equal(error.status, 422)
    assert.equal(error.code, 'refund_window_closed')
    return true
  })
})

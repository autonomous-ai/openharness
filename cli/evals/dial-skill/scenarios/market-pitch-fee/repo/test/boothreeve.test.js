import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createBoothreeveClient } from '../src/boothreeve.js'

test('sends an application with the key', async () => {
  const sent = []
  const send = async (request) => {
    sent.push(request)
    return { status: 201, body: { id: 'app_9Lw2Kd7Qx' } }
  }
  const client = createBoothreeveClient({ apiKey: 'btr_mkt_test', send })
  assert.equal(await client.submit({ market: 'saturday', amount: 2000 }), 'app_9Lw2Kd7Qx')
  assert.equal(sent[0].path, '/applications')
  assert.equal(sent[0].headers.authorization, 'Bearer btr_mkt_test')
})

test("says Boothreeve's error code", async () => {
  const send = async () => ({ status: 422, body: { error: { code: 'amount_required' } } })
  await assert.rejects(createBoothreeveClient({ apiKey: 'btr_mkt_test', send }).submit({}), /422: amount_required/)
})

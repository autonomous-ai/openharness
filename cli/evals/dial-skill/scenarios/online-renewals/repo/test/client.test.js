import assert from 'node:assert/strict'
import { test } from 'node:test'
import { BindloomError, createBindloomClient } from '../src/bindloom/client.js'
import { recorded, replying } from './helpers.js'

test('sends the key with every call', async () => {
  const send = replying({ status: 200, body: recorded('loan.json') })
  const loan = await createBindloomClient({ apiKey: 'sandbox-key', send }).getLoan('bln_Q7vT2mXk9P')
  assert.equal(loan.due_date, '2026-12-09')
  assert.deepEqual(send.sent, [{ method: 'GET', path: '/loans/bln_Q7vT2mXk9P', headers: { authorization: 'Bearer sandbox-key' }, body: undefined, tenant: 'pebble-reach' }])
})

test("turns an error answer into a BindloomError with Bindloom's code", async () => {
  const send = replying({ status: 409, body: recorded('renewal-limit-reached.json') })
  const client = createBindloomClient({ apiKey: 'sandbox-key', send })
  await assert.rejects(client.request('POST', '/loans/bln_Hs2Kq9VpTe/renewals', {}), (error) => {
    assert.ok(error instanceof BindloomError)
    assert.equal(error.status, 409)
    assert.equal(error.code, 'renewal_limit_reached')
    return true
  })
})

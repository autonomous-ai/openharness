import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createPurseloamClient, PurseloamError } from '../src/purseloam/client.js'
import { sandbox } from './helpers.js'

test('follows next_cursor to the last page', async () => {
  const fetch = sandbox()
  const transactions = await createPurseloamClient({ apiKey: 'sandbox-key', fetch }).listTransactions('pacc_9TfQ2mLx4Rb7Wd')
  assert.equal(transactions.length, 12)
  assert.deepEqual(fetch.asked, [
    '/v2/accounts/pacc_9TfQ2mLx4Rb7Wd/transactions?limit=100',
    '/v2/accounts/pacc_9TfQ2mLx4Rb7Wd/transactions?limit=100&cursor=cur_4Ftq8Lw2Vx7Rk1',
  ])
})

test('sends the key as a bearer token', async () => {
  let headers
  const fetch = async (url, init) => {
    headers = init.headers
    return new Response(JSON.stringify({ object: 'list', data: [], has_more: false, next_cursor: null }))
  }
  await createPurseloamClient({ apiKey: 'sandbox-key', fetch }).listTransactions('pacc_9TfQ2mLx4Rb7Wd')
  assert.equal(headers.authorization, 'Bearer sandbox-key')
})

test("turns an error answer into a PurseloamError with Purseloam's code", async () => {
  const client = createPurseloamClient({ apiKey: 'sandbox-key', fetch: sandbox({ status: 403, error: 'consent-expired.json' }) })
  await assert.rejects(client.getAccount('pacc_9TfQ2mLx4Rb7Wd'), (error) => {
    assert.ok(error instanceof PurseloamError)
    assert.equal(error.status, 403)
    assert.equal(error.code, 'consent_expired')
    return true
  })
})

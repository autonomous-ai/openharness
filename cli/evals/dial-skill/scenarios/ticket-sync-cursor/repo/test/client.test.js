import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTicketmoorClient } from '../src/ticketmoor/client.js'
import { RECORDED_SINCE, recordedPages, recordedTicketmoor, SANDBOX_KEY } from './helpers.js'

test('lists tickets updated since a time, 100 a page, with the API key', async () => {
  const { fetch, requests } = recordedTicketmoor()
  const page = await createTicketmoorClient({ apiKey: SANDBOX_KEY, fetch }).listTickets({ updatedSince: RECORDED_SINCE })
  assert.deepEqual(page, recordedPages()[0])
  const [{ url, headers }] = requests
  assert.equal(url.pathname, '/v2/tickets')
  assert.equal(url.searchParams.get('updated_since'), RECORDED_SINCE)
  assert.equal(url.searchParams.get('limit'), '100')
  assert.equal(headers.authorization, `Bearer ${SANDBOX_KEY}`)
})

test('fails with the status and code Ticketmoor answered', async () => {
  const fetch = async () => Response.json({ error: { code: 'key_rejected', message: 'API key revoked' } }, { status: 401 })
  const client = createTicketmoorClient({ apiKey: SANDBOX_KEY, fetch })
  await assert.rejects(client.listTickets({ updatedSince: RECORDED_SINCE }), /HTTP 401 key_rejected/)
})

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTicketStore } from '../src/store.js'
import { syncTickets } from '../src/sync.js'
import { createTicketmoorClient } from '../src/ticketmoor/client.js'
import { RECORDED_SINCE, recordedPages, recordedTicketmoor, SANDBOX_KEY } from './helpers.js'

const recordedClient = () => createTicketmoorClient({ apiKey: SANDBOX_KEY, fetch: recordedTicketmoor().fetch })

test('syncs every ticket of the recorded pages', async () => {
  const store = createTicketStore()
  const { synced } = await syncTickets({ client: recordedClient(), store, updatedSince: RECORDED_SINCE })
  assert.equal(synced, 241)
  assert.equal(store.size, 241)
})

test('replaces a ticket held from an earlier sync with its newer copy', async () => {
  const [first] = recordedPages()[0].data
  const store = createTicketStore([{ ...first, status: 'open', updated_at: '2026-09-30T23:00:00Z' }])
  await syncTickets({ client: recordedClient(), store, updatedSince: RECORDED_SINCE })
  assert.deepEqual(store.get(first.id), first)
})

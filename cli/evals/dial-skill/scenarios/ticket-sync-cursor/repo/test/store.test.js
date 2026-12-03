import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTicketStore } from '../src/store.js'

const ticket = (status, updatedAt) => ({ id: 'tkt_48133', subject: 'Guide was not at the meeting point', status, updated_at: updatedAt })

test('keeps one copy of a ticket, the one updated last', () => {
  const store = createTicketStore([ticket('open', '2026-10-02T08:00:00Z')])
  store.upsert(ticket('solved', '2026-10-03T09:30:00Z'))
  store.upsert(ticket('pending', '2026-10-02T12:00:00Z'))
  assert.equal(store.size, 1)
  assert.equal(store.get('tkt_48133').status, 'solved')
})

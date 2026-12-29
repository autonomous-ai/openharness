import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ticketEmail } from '../src/jobs/ticket-emails.js'

test('queues the ticket email to the booking address', () => {
  assert.deepEqual(ticketEmail({ id: 'BK-7', email: 'ana@farecoble.io' }).body.payload, { bookingId: 'BK-7', to: 'ana@farecoble.io' })
})

test('refuses a booking with no address', () => {
  assert.throws(() => ticketEmail({ id: 'BK-8' }), /BK-8 has no email address/)
})

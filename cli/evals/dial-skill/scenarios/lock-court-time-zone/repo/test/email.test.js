const assert = require('node:assert/strict')
const { test } = require('node:test')
const { confirmation } = require('../src/email')

const club = { name: 'Netcord Hill Lawn Tennis Club', timeZone: 'Europe/London', replyTo: 'bookings@netcordhill.io' }
const booking = { court: 'Court 1', starts_at: '2026-01-17T18:30:00Z', duration_min: 90, member: { name: 'Owen Castell' } }

test('names the court, the day and the time in the subject', () => {
  assert.equal(confirmation(booking, club).subject, 'Court 1 booked: Sat, 17 Jan 2026, 18:30 UTC')
})

test('greets the member by first name and gives the length of the booking', () => {
  const { body } = confirmation(booking, club)
  assert.match(body, /^Hello Owen,/)
  assert.match(body, /for 90 minutes\./)
})

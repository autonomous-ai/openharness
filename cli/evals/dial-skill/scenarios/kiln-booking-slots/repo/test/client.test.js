const assert = require('node:assert/strict')
const { test } = require('node:test')
const { createSaggarbookClient, SaggarbookError } = require('../src/saggarbook/client.js')
const { recorded, replying } = require('./helpers.js')

test('a booking is sent with the key, in Saggarbook’s field names', async () => {
  const send = replying({ status: 201, body: recorded('booking-created.json') })
  const client = createSaggarbookClient({ apiKey: 'sandbox-key', send })
  const booking = await client.createBooking('srs_K7m2Pq9Wd4Lx', { startsAt: '2026-12-08T07:00:00Z', endsAt: '2026-12-08T19:00:00Z', customer: 'scu_Lq4Tn8Wz2Kd6', note: 'kiln firing' })
  assert.equal(booking.status, 'confirmed')
  assert.deepEqual(send.sent[0].headers, { authorization: 'Bearer sandbox-key' })
  assert.deepEqual(send.sent[0].body, { starts_at: '2026-12-08T07:00:00Z', ends_at: '2026-12-08T19:00:00Z', customer: 'scu_Lq4Tn8Wz2Kd6', note: 'kiln firing' })
})

test('a cancel posts to the booking', async () => {
  const send = replying({ status: 200, body: recorded('booking-cancelled.json') })
  const cancelled = await createSaggarbookClient({ apiKey: 'sandbox-key', send }).cancelBooking('sbk_Wn4Qz7Lm2Xc9')
  assert.equal(cancelled.status, 'cancelled')
  assert.equal(send.sent[0].path, '/bookings/sbk_Wn4Qz7Lm2Xc9/cancel')
})

test("an error answer throws Saggarbook's code", async () => {
  const send = replying({ status: 409, body: recorded('slot-taken.json') })
  const client = createSaggarbookClient({ apiKey: 'sandbox-key', send })
  await assert.rejects(client.createBooking('srs_K7m2Pq9Wd4Lx', {}), (error) => error instanceof SaggarbookError && error.code === 'slot_taken')
})

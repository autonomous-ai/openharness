import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createLanebuoyClient } from '../src/lanebuoy.js'
import { lanebuoyBooking } from './helpers.js'

test("asks for the day's bookings with the key", async () => {
  const asked = []
  const send = async (request) => {
    asked.push(request)
    return { status: 200, body: { object: 'list', data: [lanebuoyBooking()] } }
  }
  const client = createLanebuoyClient({ apiKey: 'lnb_bkg_test', send })
  assert.equal((await client.bookingsOn('2026-12-10')).length, 1)
  assert.equal(asked[0].path, '/bookings?day=2026-12-10')
  assert.equal(asked[0].headers.authorization, 'Bearer lnb_bkg_test')
})

test("says Lanebuoy's error code", async () => {
  const send = async () => ({ status: 401, body: { error: { code: 'unauthorized' } } })
  await assert.rejects(createLanebuoyClient({ apiKey: 'lnb_bkg_test', send }).bookingsOn('2026-12-10'), /401: unauthorized/)
})

test('refuses to start with no key', () => {
  assert.throws(() => createLanebuoyClient({ apiKey: '' }), /LANEBUOY_API_KEY/)
})

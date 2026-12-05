import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createSeedtallyClient, SeedtallyError } from '../src/seedtally/client.js'
import { recorded, replying } from './helpers.js'

test('every request carries the key and the API version', async () => {
  const send = replying({ status: 200, body: recorded('subscription.json') })
  const client = createSeedtallyClient({ apiKey: 'sandbox-key', send })
  const subscription = await client.getSubscription('ssub_7Qd2LmW9xKe4Rt')
  assert.equal(subscription.season_pauses, 1)
  assert.deepEqual(send.sent[0].headers, { authorization: 'Bearer sandbox-key', 'seedtally-version': '2026-09' })
})

test('the deliveries come back as a plain list', async () => {
  const send = replying({ status: 200, body: recorded('deliveries.json') })
  const deliveries = await createSeedtallyClient({ apiKey: 'sandbox-key', send }).listDeliveries('ssub_7Qd2LmW9xKe4Rt')
  assert.equal(deliveries.length, 6)
  assert.equal(deliveries[0].status, 'locked')
})

test("an error answer throws Seedtally's code", async () => {
  const send = replying({ status: 409, body: recorded('delivery-locked.json') })
  const client = createSeedtallyClient({ apiKey: 'sandbox-key', send })
  await assert.rejects(client.request('POST', '/subscriptions/ssub_7Qd2LmW9xKe4Rt/deliveries/sdl_Rm8Kd3Wq6Tz1Pv/pause', {}),
    (error) => error instanceof SeedtallyError && error.status === 409 && error.code === 'delivery_locked')
})

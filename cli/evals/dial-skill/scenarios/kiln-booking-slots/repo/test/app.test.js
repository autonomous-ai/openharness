const assert = require('node:assert/strict')
const { test } = require('node:test')
const { createApp } = require('../src/app.js')
const { createSaggarbookClient } = require('../src/saggarbook/client.js')
const { recorded, replying, priya } = require('./helpers.js')

const NOW = Date.parse('2026-11-30T12:00:00Z')

function appWith(send) {
  return createApp({ saggarbook: createSaggarbookClient({ apiKey: 'sandbox-key', send }), now: () => NOW })
}

test("a kiln's listing shows its bookings that stand, for the next month", async () => {
  const send = replying({ status: 200, body: recorded('bookings-big-electric.json') })
  const reply = await appWith(send).handle({ method: 'GET', path: '/kiln/bookings', query: { kiln: 'big-electric' }, member: priya })
  assert.equal(reply.status, 200)
  assert.deepEqual(reply.body.bookings.map(({ id }) => id), ['sbk_Rt6Ys1Kp8Vd3', 'sbk_Wn4Qz7Lm2Xc9'])
  assert.equal(send.sent[0].path, '/resources/srs_K7m2Pq9Wd4Lx/bookings?from=2026-11-30T12%3A00%3A00.000Z&to=2026-12-31T12%3A00%3A00.000Z')
})

test('an unknown kiln is a 404', async () => {
  const reply = await appWith(replying()).handle({ method: 'GET', path: '/kiln/bookings', query: { kiln: 'raku' }, member: priya })
  assert.equal(reply.status, 404)
})

test('nobody signed in gets nothing', async () => {
  const reply = await appWith(replying()).handle({ method: 'GET', path: '/kiln/bookings', query: { kiln: 'big-electric' } })
  assert.equal(reply.status, 401)
})

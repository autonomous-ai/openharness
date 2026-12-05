import assert from 'node:assert/strict'
import { test } from 'node:test'
import { deskOn, recorded, replying } from './helpers.js'

test('lists the loans still out', async () => {
  const { app } = deskOn('2026-12-01')
  const reply = await app.handle({ method: 'GET', path: '/loans' })
  assert.deepEqual(reply.body.map(({ id }) => id), ['LN-5521', 'LN-5524', 'LN-5530'])
})

test('takes a tool back on its due date, and charges nothing', async () => {
  const { app, store, send } = deskOn('2026-12-03')
  const reply = await app.handle({ method: 'POST', path: '/loans/LN-5521/return' })
  assert.deepEqual(reply, { status: 303, headers: { location: '/loans' } })
  assert.equal(store.get('LN-5521').returned, '2026-12-03')
  assert.deepEqual(send.sent, [])
})

test('takes a tool back only once', async () => {
  const { app } = deskOn('2026-12-03')
  await app.handle({ method: 'POST', path: '/loans/LN-5521/return' })
  assert.equal((await app.handle({ method: 'POST', path: '/loans/LN-5521/return' })).status, 409)
})

test("charges a year's membership through Dueslate, half on a concession", async () => {
  const send = replying({ status: 200, body: recorded('charge-dues.json') }, { status: 200, body: recorded('charge-dues.json') })
  const { app } = deskOn('2026-12-01', { send })
  await app.handle({ method: 'POST', path: '/members/M-1108/dues' })
  await app.handle({ method: 'POST', path: '/members/M-1172/dues' })
  assert.deepEqual(send.sent.map(({ body }) => [body.customer, body.amount, body.currency]), [['dcus_K4p8Tz2Ld9', 2400, 'gbp'], ['dcus_W2n6Vb8Hq3', 1200, 'gbp']])
  assert.equal(send.sent[0].headers['idempotency-key'], 'dues-M-1108-2026')
})

test('answers 502 when Dueslate refuses a charge', async () => {
  const send = replying({ status: 402, body: recorded('no-payment-method.json') })
  const reply = await deskOn('2026-12-01', { send }).app.handle({ method: 'POST', path: '/members/M-1108/dues' })
  assert.deepEqual(reply, { status: 502, body: { error: 'Dueslate answered 402 no_payment_method' } })
})

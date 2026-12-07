import assert from 'node:assert/strict'
import { test } from 'node:test'
import { appWith, okonjoBox, recorded, replying } from './helpers.js'

test('the box page lists the next deliveries and their state', async () => {
  const send = replying({ status: 200, body: recorded('deliveries.json') })
  const { app } = appWith([okonjoBox()], send)
  const page = await app.handle({ method: 'GET', path: '/boxes/TC-0412' })
  assert.equal(page.status, 200)
  assert.match(page.body, /Medium box for Okonjo/)
  assert.equal(page.body.match(/<li data-delivery=/g).length, 6)
  assert.match(page.body, /data-delivery="sdl_Ys2Nh5Vb8Qc4Lm">Thursday 10 December <span>Paused/)
  assert.match(page.body, /data-delivery="sdl_Rm8Kd3Wq6Tz1Pv">Thursday 26 November <span>Packed, too late to change/)
  assert.deepEqual(send.sent.map(({ method, path }) => `${method} ${path}`), ['GET /subscriptions/ssub_7Qd2LmW9xKe4Rt/deliveries'])
})

test('changing the box size goes to Seedtally and back to the page', async () => {
  const send = replying({ status: 200, body: recorded('plan-changed.json') })
  const { app, store } = appWith([okonjoBox()], send)
  const reply = await app.handle({ method: 'POST', path: '/boxes/TC-0412/plan', body: { plan: 'large' } })
  assert.equal(reply.status, 303)
  assert.equal(reply.headers.location, '/boxes/TC-0412')
  assert.deepEqual(send.sent[0].body, { plan: 'large' })
  assert.equal(store.get('TC-0412').plan, 'large')
})

test('a plan the farm does not sell is refused before Seedtally', async () => {
  const { app, send } = appWith([okonjoBox()])
  const reply = await app.handle({ method: 'POST', path: '/boxes/TC-0412/plan', body: { plan: 'huge' } })
  assert.equal(reply.status, 400)
  assert.equal(send.sent.length, 0)
})

test('an unknown box is a 404', async () => {
  const { app } = appWith([okonjoBox()])
  assert.equal((await app.handle({ method: 'GET', path: '/boxes/TC-9999' })).status, 404)
})

test("Seedtally's error becomes a 502 naming its code", async () => {
  const send = replying({ status: 401, body: recorded('unauthorized.json') })
  const { app } = appWith([okonjoBox()], send)
  const reply = await app.handle({ method: 'GET', path: '/boxes/TC-0412' })
  assert.equal(reply.status, 502)
  assert.match(reply.body.error, /401 unauthorized/)
})

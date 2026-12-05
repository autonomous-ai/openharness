import assert from 'node:assert/strict'
import { test } from 'node:test'
import { appWith, recorded, replying } from './helpers.js'

test('lists the patron\'s loans with their due dates', async () => {
  const { app } = appWith()
  const page = await app.handle({ method: 'GET', path: '/account/loans' })
  assert.equal(page.status, 200)
  assert.match(page.body, /The Salt Path<\/span> <span class="author">Raynor Winn/)
  assert.match(page.body, /Due 9 December/)
  assert.match(page.body, /Due 16 December/)
})

test('cancels a hold through Bindloom and goes back to the holds page', async () => {
  const send = replying({ status: 200, body: recorded('hold-cancelled.json') })
  const { app } = appWith(undefined, send)
  const reply = await app.handle({ method: 'POST', path: '/holds/bhd_2Rm8Xq4KtL/cancel', body: {} })
  assert.deepEqual(reply, { status: 303, headers: { location: '/account/holds' } })
  assert.deepEqual(send.sent.map(({ method, path }) => `${method} ${path}`), ['DELETE /holds/bhd_2Rm8Xq4KtL'])
})

test('answers 404 for a page it does not have', async () => {
  const { app } = appWith()
  assert.equal((await app.handle({ method: 'GET', path: '/account/fines' })).status, 404)
})

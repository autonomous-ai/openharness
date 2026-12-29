import assert from 'node:assert/strict'
import { test } from 'node:test'
import { appWith, get, keyOn } from './helpers.js'

test('gives current conditions to a key and to a call with none', async () => {
  const app = appWith()
  const keyed = await get(app, '/v1/current', { key: keyOn('free') })
  assert.equal(keyed.status, 200)
  assert.equal(keyed.body.name, 'Lewes')
  assert.equal((await get(app, '/v1/current')).status, 200)
})

test('forecasts as many days as the plan allows, and no more', async () => {
  const app = appWith()
  assert.equal((await get(app, '/v1/forecast', { key: keyOn('free') })).body.days.length, 7)
  assert.equal((await get(app, '/v1/forecast', { key: keyOn('developer'), query: { place: 'rye', days: '14' } })).body.days.length, 14)
  const over = await get(app, '/v1/forecast', { key: keyOn('free'), query: { place: 'rye', days: '10' } })
  assert.deepEqual([over.status, over.body.error.code], [403, 'plan_limit'])
  assert.equal((await get(app, '/v1/forecast')).body.days.length, 3)
})

test('gives history on the Business plan only', async () => {
  const app = appWith()
  assert.equal((await get(app, '/v1/history', { key: keyOn('business') })).status, 200)
  assert.equal((await get(app, '/v1/history', { key: keyOn('developer') })).status, 403)
})

test('refuses a key it does not know', async () => {
  const reply = await get(appWith(), '/v1/current', { key: 'wsk_local_gone_0000' })
  assert.deepEqual([reply.status, reply.body.error.code], [401, 'bad_key'])
})

test('answers errors in the one shape the docs give', async () => {
  const reply = await get(appWith(), '/v1/current', { query: { place: 'atlantis' } })
  assert.deepEqual(reply, { status: 404, headers: { 'content-type': 'application/json; charset=utf-8' }, body: { error: { code: 'no_place', message: 'No place atlantis.' } } })
})

test('answers /health with no key', async () => {
  assert.equal((await appWith().handle({ method: 'GET', path: '/health' })).status, 200)
})

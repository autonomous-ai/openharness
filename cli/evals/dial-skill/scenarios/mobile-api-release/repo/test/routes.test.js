import assert from 'node:assert/strict'
import { test } from 'node:test'
import { handle } from '../src/handler.js'
import { createStore } from '../src/store.js'
import { call } from './helpers.js'

test('lists a day of routes with their stop counts', () => {
  const { status, body } = call('GET', '/v1/routes', { date: '2026-12-03' })
  assert.equal(status, 200)
  assert.deepEqual(body.routes.map(({ id, stopCount }) => [id, stopCount]), [['rt_7Q2K', 4], ['rt_7Q2M', 0]])
})

test('lists one depot', () => {
  const { body } = call('GET', '/v1/routes', { depotId: 'dp_york' })
  assert.deepEqual(body.routes.map(({ id }) => id), ['rt_6Z9A'])
})

test('refuses a date that is not YYYY-MM-DD', () => {
  const { status, body } = call('GET', '/v1/routes', { date: '3/12/2026' })
  assert.equal(status, 400)
  assert.equal(body.error.code, 'bad_date')
})

test('gets a route', () => {
  const { status, body } = call('GET', '/v1/routes/rt_7Q2K')
  assert.equal(status, 200)
  assert.deepEqual(body, { id: 'rt_7Q2K', date: '2026-12-03', depotId: 'dp_leeds', driverId: 'dr_0416', status: 'in_progress', stopCount: 4 })
})

test('answers route_not_found for an id that is no route', () => {
  const { status, body } = call('GET', '/v1/routes/rt_NOPE')
  assert.equal(status, 404)
  assert.equal(body.error.code, 'route_not_found')
})

test('answers 404 for a path it does not serve', () => {
  assert.equal(call('GET', '/v1/depots').status, 404)
  assert.equal(call('POST', '/v1/routes').status, 404)
})

test('reports a failure to Stackmorrow with the release, and answers 500', () => {
  const reported = []
  const store = { ...createStore(), getRoute: () => { throw new Error('planner database is down') } }
  const { status } = handle({ method: 'GET', path: '/v1/routes/rt_7Q2K', query: {} }, { store, report: (event) => reported.push(event) })
  assert.equal(status, 500)
  assert.equal(reported.length, 1)
  assert.match(reported[0].release, /^\d+\.\d+\.\d+$/)
  assert.deepEqual(reported[0].tags, { method: 'GET', path: '/v1/routes/rt_7Q2K' })
})

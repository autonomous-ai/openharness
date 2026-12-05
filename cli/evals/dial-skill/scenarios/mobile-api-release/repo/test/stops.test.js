import assert from 'node:assert/strict'
import { test } from 'node:test'
import { call } from './helpers.js'

test("lists a route's stops in driving order", () => {
  const { status, body } = call('GET', '/v1/routes/rt_7Q2K/stops')
  assert.equal(status, 200)
  assert.equal(body.routeId, 'rt_7Q2K')
  assert.deepEqual(body.stops.map(({ id, sequence }) => [id, sequence]), [['st_299', 1], ['st_300', 2], ['st_301', 3], ['st_302', 4]])
})

test('gives each stop its place, window, status and eta', () => {
  const { body } = call('GET', '/v1/routes/rt_7Q2K/stops')
  assert.deepEqual(body.stops[2], {
    id: 'st_301',
    sequence: 3,
    address: '14 Kirkstall Road, Leeds',
    location: { lat: 53.8027, lng: -1.5701 },
    window: { from: '11:00', to: '12:00' },
    status: 'pending',
    eta: '2026-12-03T11:20:00Z',
  })
  assert.equal(body.stops[0].eta, null)
})

test('filters by status', () => {
  const { body } = call('GET', '/v1/routes/rt_7Q2K/stops', { status: 'pending' })
  assert.deepEqual(body.stops.map(({ id }) => id), ['st_301'])
})

test('refuses a status it does not know', () => {
  const { status, body } = call('GET', '/v1/routes/rt_7Q2K/stops', { status: 'late' })
  assert.equal(status, 400)
  assert.equal(body.error.code, 'bad_status')
})

test('answers an empty list for a route with no stops yet, and route_not_found for no route', () => {
  assert.deepEqual(call('GET', '/v1/routes/rt_7Q2M/stops').body, { routeId: 'rt_7Q2M', stops: [] })
  const { status, body } = call('GET', '/v1/routes/rt_NOPE/stops')
  assert.equal(status, 404)
  assert.equal(body.error.code, 'route_not_found')
})

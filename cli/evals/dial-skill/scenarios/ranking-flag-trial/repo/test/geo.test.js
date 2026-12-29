import assert from 'node:assert/strict'
import { test } from 'node:test'
import { distanceKm } from '../src/geo.js'

test('measures Bristol to Bath at about 18 km', () => {
  const km = distanceKm({ lat: 51.4545, lng: -2.5879 }, { lat: 51.3811, lng: -2.359 })
  assert.ok(km > 17 && km < 18, String(km))
})

test('is 0 from a point to itself', () => {
  assert.equal(distanceKm({ lat: 51.4545, lng: -2.5879 }, { lat: 51.4545, lng: -2.5879 }), 0)
})

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { climbM, distanceKm } from '../src/stats.js'

test('measures a degree of latitude as about 111 km', () => {
  assert.equal(Math.round(distanceKm([[54, -3, 0], [55, -3, 0]])), 111)
})

// The club's rule (docs/season-refresh.md): a rise counts once it is 5 m above the lowest point since the last one
// counted, so a GPS wobble of a few metres adds nothing.
test('counts climb from 5 m rises only', () => {
  const points = [100, 103, 101, 104, 110, 108, 120].map((ele) => [54, -3, ele])
  assert.equal(climbM(points), 22)
})

test('counts no climb on a walk that only wobbles', () => {
  const points = [200, 202, 199, 203, 200, 201].map((ele) => [54, -3, ele])
  assert.equal(climbM(points), 0)
})

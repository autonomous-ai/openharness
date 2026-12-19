import assert from 'node:assert/strict'
import { test } from 'node:test'
import { climbM, distanceKm, notAgreed } from '../src/route.js'

const points = [{ x: 0, y: 0, h: 10 }, { x: 3000, y: 4000, h: 45, land: 'top-field' }, { x: 0, y: 0, h: 10 }]

test('a route is as long as its legs, to the nearest 100 metres', () => {
  assert.equal(distanceKm(points), 10)
})

test('only the ups count as climb', () => {
  assert.equal(climbM(points), 35)
})

test('a route waits on the land it crosses, and on no other', () => {
  const land = [{ land: 'top-field', agreed: false }, { land: 'orchard', agreed: false }]
  assert.deepEqual(notAgreed({ points }, land).map((one) => one.land), ['top-field'])
  assert.deepEqual(notAgreed({ points }, [{ land: 'top-field', agreed: true }]), [])
})

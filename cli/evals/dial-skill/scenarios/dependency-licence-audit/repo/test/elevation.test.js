import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { elevationSummary } from '../src/elevation.js'
import { gpxFromTrail, trailFromGpx } from '../src/gpx.js'

const xml = readFileSync(new URL('./trails/besseggen.gpx', import.meta.url), 'utf8')

test('climb and descent of a recorded track', () => {
  const { climb, descent } = elevationSummary(trailFromGpx('besseggen', xml))
  assert.equal(climb, 1050)
  assert.equal(descent, 1030)
})

test('a track written back reads the same', () => {
  const trail = trailFromGpx('besseggen', xml)
  assert.deepEqual(trailFromGpx('besseggen', gpxFromTrail({ ...trail, name: 'Besseggen' })).points, trail.points)
})

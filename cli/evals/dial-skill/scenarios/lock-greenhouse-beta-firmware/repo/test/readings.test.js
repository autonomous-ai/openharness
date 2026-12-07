import assert from 'node:assert/strict'
import { test } from 'node:test'
import { latestByBed, moisturePercent } from '../src/readings.js'

test('reads a 2.x sensor\'s moisture as a percentage', () => {
  assert.equal(moisturePercent({ firmware: '2.9.4', moisture: 48 }), 48)
})

test('keeps the newest reading of each bed, in bed order', () => {
  const readings = [
    { bed: 'bed-10', at: '2026-12-05T06:00:00Z', moisture: 30 },
    { bed: 'bed-2', at: '2026-12-05T05:00:00Z', moisture: 31 },
    { bed: 'bed-2', at: '2026-12-05T06:00:00Z', moisture: 32 },
  ]
  assert.deepEqual(latestByBed(readings).map(({ bed, moisture }) => [bed, moisture]), [['bed-2', 32], ['bed-10', 30]])
})

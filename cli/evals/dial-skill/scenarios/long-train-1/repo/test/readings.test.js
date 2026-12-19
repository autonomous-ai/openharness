import assert from 'node:assert/strict'
import { test } from 'node:test'
import { known, parseReadings, total } from '../src/readings.js'

const HEAD = 'time,temp_c,rain_mm,pressure_hpa,wind_ms'

test('a line is a row of numbers with its time', () => {
  assert.deepEqual(parseReadings(`${HEAD}\n2026-11-03T06:00,2.4,0.6,1012.8,3.1\n`), [
    { time: '2026-11-03T06:00', temp_c: 2.4, rain_mm: 0.6, pressure_hpa: 1012.8, wind_ms: 3.1 },
  ])
})

test('an empty cell is no reading, and counts for nothing', () => {
  const rows = parseReadings(`${HEAD}\n2026-11-03T06:00,,0.6,1012.8,\n2026-11-03T09:00,5.0,0.2,1012.1,2.0`)
  assert.deepEqual(known(rows, 'temp_c'), [5])
  assert.equal(total(rows, 'rain_mm').toFixed(1), '0.8')
})

test('a line with a cell too few is refused', () => {
  assert.throws(() => parseReadings(`${HEAD}\n2026-11-03T06:00,2.4,0.6`), /5 cells/)
})

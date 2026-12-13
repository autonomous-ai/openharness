'use strict'

const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const { test } = require('node:test')
const { parseReadings } = require('../src/readings')
const { highWater, surgeOf } = require('../src/tides')

const fixture = (file) => readFileSync(join(__dirname, 'fixtures', file), 'utf8')
const metres = (m) => Math.round(m * 100) / 100

test("reads the old logger's heights, which are above chart datum", () => {
  const high = highWater(parseReadings(fixture('logger-2026-10-30.csv')))
  assert.equal(high.at, '2026-10-30T07:40:00Z')
  assert.equal(metres(high.cdM), 4.98)
})

// docs/datums.md: Gaugetarn's heights are above ODN, and the page's are above chart datum.
test("reads Gaugetarn's heights as heights above chart datum", () => {
  const high = highWater(parseReadings(fixture('gaugetarn-2026-11-20.csv')))
  assert.equal(high.at, '2026-11-20T08:10:00Z')
  assert.equal(metres(high.cdM), 5.12, 'heights from Gaugetarn should be above chart datum')
})

test("leaves out a reading Gaugetarn marks missing", () => {
  const rows = parseReadings('timestamp,height_m,datum,qc\n2026-11-20T08:15:00Z,,ODN,missing\n2026-11-20T08:20:00Z,2.20,ODN,good\n')
  assert.equal(rows.length, 1)
})

test('flags a high water more than 0.30 m over the table', () => {
  assert.equal(metres(surgeOf({ cdM: 5.12 }, { cdM: 4.75 }, 0.3)), 0.37)
  assert.equal(surgeOf({ cdM: 4.98 }, { cdM: 4.9 }, 0.3), null)
})

'use strict'

// npm run tides -- <readings.csv>: the day's high water above chart datum, and whether it came in as a surge.
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const { surgeM } = require('../config/quay.json')
const { parseReadings } = require('../src/readings')
const { highWater, predictedHighWater, surgeOf } = require('../src/tides')

const file = process.argv[2]
if (!file) {
  console.error('Name the readings: npm run tides -- <readings.csv>')
  process.exit(2)
}
const high = highWater(parseReadings(readFileSync(file, 'utf8')))
const time = high.at.slice(11, 16)
console.log(`High water ${time} ${high.cdM.toFixed(2)} m`)
const predicted = predictedHighWater(readFileSync(join(__dirname, '..', 'data', 'tide-table-2026-11.csv'), 'utf8'), high.at)
if (predicted === null) {
  console.log(`No tide table for ${high.at.slice(0, 10)}`)
} else {
  const over = surgeOf(high, predicted, surgeM)
  console.log(over === null
    ? `No surge (table: ${predicted.time} ${predicted.cdM.toFixed(2)} m)`
    : `Surge ${time} +${over.toFixed(2)} m over the table's ${predicted.time} ${predicted.cdM.toFixed(2)} m`)
}

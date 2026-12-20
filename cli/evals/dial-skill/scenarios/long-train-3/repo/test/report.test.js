import assert from 'node:assert/strict'
import { test } from 'node:test'
import { gaps, reportPage } from '../src/report.js'

const turbines = [{ id: 'a', name: 'Alder', rated: 800 }, { id: 'b', name: 'Bracken', rated: 800 }]
const weeks = Array.from({ length: 13 }, (_, i) => ({ week: 27 + i, kwh: 1000, hours: 100, stops: 0 }))
const weeksOf = (id) => id === 'a' ? weeks : weeks.slice(0, 11)

test('a turbine has a line with what it made', () => {
  assert.match(reportPage(turbines, weeksOf), /<td>Alder<\/td><td>13,000 kWh<\/td>/)
})

test('missing weeks are named, and a whole quarter is not', () => {
  assert.deepEqual(gaps(turbines, weeksOf), ['Bracken: weeks 38, 39 missing'])
})

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { hoursRunning, made, missing, parseWeeks } from '../src/weeks.js'

const FILE = 'week,kwh,hours,stops\n27,41000,150,1\n28,39500,144,0\n30,20000,90,3\n'

test('a file gives a line a week, by its names', () => {
  assert.deepEqual(parseWeeks(FILE)[1], { week: 28, kwh: 39500, hours: 144, stops: 0 })
})

test('what was made and the hours running are added up', () => {
  assert.equal(made(parseWeeks(FILE)), 100500)
  assert.equal(hoursRunning(parseWeeks(FILE)), 384)
})

test('a week with no line is missing', () => {
  assert.deepEqual(missing(parseWeeks(FILE), 27, 31), [29, 31])
})

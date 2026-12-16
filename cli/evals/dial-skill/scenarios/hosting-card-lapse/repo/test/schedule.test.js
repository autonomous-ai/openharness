'use strict'

const test = require('node:test')
const assert = require('node:assert')
const { onAir } = require('../src/schedule.js')

const SCHEDULE = [
  { day: 'Mon', start: '07:00', end: '10:00', show: 'Knowe Breakfast', host: 'Callum Breck' },
  { day: 'Mon', start: '10:00', end: '13:00', show: 'Market Day', host: 'Ailsa Tod' },
]

test('finds the show on air, its end belonging to the next one', () => {
  assert.strictEqual(onAir(SCHEDULE, new Date(2026, 11, 14, 8, 30)).show, 'Knowe Breakfast')
  assert.strictEqual(onAir(SCHEDULE, new Date(2026, 11, 14, 10, 0)).show, 'Market Day')
})

test('plays the overnight loop between shows', () => {
  assert.strictEqual(onAir(SCHEDULE, new Date(2026, 11, 14, 23, 0)), null)
})

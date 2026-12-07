'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { buildDays } = require('../src/timetable')

const sailing = (id, serviceDate, departs, extra = {}) => ({
  id, service_date: serviceDate, departs, crossing_minutes: 35, from: 'Slipway End', to: 'Carrick Holm', status: 'scheduled', note: null,
  ...extra,
})

test('lists each day in date order, its sailings by departure', () => {
  const days = buildDays([sailing('c', '2026-12-11', '13:15'), sailing('a', '2026-12-10', '17:30'), sailing('b', '2026-12-11', '11:05')])
  assert.deepEqual(days.map((day) => [day.date, day.sailings.map((one) => one.id)]), [['2026-12-10', ['a']], ['2026-12-11', ['b', 'c']]])
})

test('leaves a cancelled sailing off', () => {
  const days = buildDays([sailing('a', '2026-12-10', '13:15'), sailing('b', '2026-12-10', '17:30', { status: 'cancelled' })])
  assert.deepEqual(days[0].sailings.map((one) => one.id), ['a'])
})

test("keeps the operator's note", () => {
  const [day] = buildDays([sailing('a', '2026-12-10', '13:15', { note: 'Extra sailing' })])
  assert.equal(day.sailings[0].note, 'Extra sailing')
})

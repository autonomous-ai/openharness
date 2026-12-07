import assert from 'node:assert/strict'
import { test } from 'node:test'
import { csvOf, hoursOf, weekHours } from '../src/hours.js'

test('counts a day shift', () => {
  assert.equal(hoursOf({ start: '07:00', end: '15:00' }), 8)
})

test('counts a shift that ends after midnight', () => {
  assert.equal(hoursOf({ start: '18:00', end: '00:30' }), 6.5)
})

test('totals the week by name', () => {
  const rows = weekHours([{ name: 'Sam', start: '08:00', end: '16:00' }, { name: 'Dan', start: '07:00', end: '15:00' }, { name: 'Sam', start: '09:00', end: '17:00' }])
  assert.equal(csvOf(rows), 'name,hours\nDan,8.00\nSam,16.00\n')
})

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { byStart, label } from '../src/tours.js'

const tours = JSON.parse(readFileSync(new URL('../data/tours.json', import.meta.url), 'utf8'))

test('lists tours in start order', () => {
  assert.deepEqual(byStart(tours).map((tour) => tour.start), ['9:30', '10:15', '11:00', '14:00'])
})

test('labels a tour with its start, distance and length', () => {
  const ridge = tours.find((tour) => tour.id === 'sunday-ridge')
  assert.equal(label(ridge), '9:30 Sunday Ridge (12 km, 4 h 30 min)')
})

test('labels a whole-hour tour without minutes', () => {
  assert.equal(label({ start: '10:00', name: 'Short Loop', distance_km: 4, minutes: 120 }), '10:00 Short Loop (4 km, 2 h)')
})

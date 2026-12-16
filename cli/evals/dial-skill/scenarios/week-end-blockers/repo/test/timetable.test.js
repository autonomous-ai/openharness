import assert from 'node:assert/strict'
import { test } from 'node:test'
import { loadTimetable, sailingsOn } from '../src/timetable.js'

const winter = loadTimetable('winter-2027')

test('a weekday has five sailings, in the order they leave', () => {
  assert.deepEqual(sailingsOn(winter, '2026-01-05').map((s) => s.leaves), ['07:10', '09:40', '12:15', '14:30', '17:05'])
})

test('a Sunday has the two midday sailings', () => {
  assert.deepEqual(sailingsOn(winter, '2026-01-11').map((s) => s.leaves), ['12:15', '14:30'])
})

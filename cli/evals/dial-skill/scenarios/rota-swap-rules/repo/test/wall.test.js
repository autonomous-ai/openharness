import assert from 'node:assert/strict'
import { test } from 'node:test'
import { byDay } from '../src/wall.js'

test('puts each shift under its own day, Monday first', () => {
  const days = byDay([
    { date: '2026-12-14', start: '07:00', end: '15:00', name: 'Priya' },
    { date: '2026-12-20', start: '09:00', end: '15:00', name: 'Leah' },
  ])
  assert.deepEqual(days.map((day) => day.map((one) => one.name)), [['Priya'], [], [], [], [], [], ['Leah']])
})

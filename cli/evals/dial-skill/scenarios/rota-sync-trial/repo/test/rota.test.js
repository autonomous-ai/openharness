import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { parseRota } from '../src/rota.js'

test('reads every shift of the month', () => {
  const shifts = parseRota(readFileSync('rota/2026-12.csv', 'utf8'))
  assert.equal(shifts.length, 40)
  assert.deepEqual(shifts[0], { date: '2026-12-01', start: '09:00', end: '15:00', role: 'phones', volunteer: 'Aled Pryce' })
})

test('every rota volunteer has a calendar', () => {
  const shifts = parseRota(readFileSync('rota/2026-12.csv', 'utf8'))
  const volunteers = JSON.parse(readFileSync('data/volunteers.json', 'utf8')).map(({ name }) => name)
  for (const { volunteer } of shifts) assert.ok(volunteers.includes(volunteer), volunteer)
})

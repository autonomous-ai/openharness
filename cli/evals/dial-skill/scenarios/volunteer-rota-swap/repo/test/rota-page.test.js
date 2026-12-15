import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { dayLabel, rotaPage } from '../src/rota-page.js'

const week = JSON.parse(readFileSync('data/shifts/2026-12-07.json', 'utf8'))

test('labels a day as the posters do', () => {
  assert.equal(dayLabel('2026-12-12'), 'Sat 12 Dec')
  assert.equal(dayLabel('2026-12-07'), 'Mon 7 Dec')
})

test('lists every shift of the week, by day and start', () => {
  const page = rotaPage(week)
  const rows = page.split('\n').filter((line) => line.includes('<tr>'))
  assert.equal(rows.length, week.shifts.length)
  assert.match(rows[0], /Mon 7 Dec/)
  assert.match(rows.at(-1), /Sun 13 Dec.*Bram Ostley/)
})

test('keeps a name as text', () => {
  const page = rotaPage({ week: '2026-12-07', shifts: [{ day: '2026-12-07', start: '10:00', end: '12:00', role: 'morning', volunteer: 'A <b>' }] })
  assert.match(page, /A &lt;b&gt;/)
})

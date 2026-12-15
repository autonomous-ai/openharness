import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { dayLabel, rotaPage } from '../src/rota-page.js'

const week = JSON.parse(readFileSync('data/shifts/2026-12-14.json', 'utf8'))

test('labels a day as the posters do', () => {
  assert.equal(dayLabel('2026-12-19'), 'Sat 19 Dec')
  assert.equal(dayLabel('2026-12-14'), 'Mon 14 Dec')
})

test('lists every shift of the week, by day and start', () => {
  const page = rotaPage(week)
  const rows = page.split('\n').filter((line) => line.includes('<tr>'))
  assert.equal(rows.length, week.shifts.length)
  assert.match(rows[0], /Mon 14 Dec/)
  assert.match(rows.at(-1), /Sun 20 Dec.*Bram Ostley/)
})

test('keeps a name as text', () => {
  const page = rotaPage({ week: '2026-12-14', shifts: [{ day: '2026-12-14', start: '10:00', end: '12:00', role: 'morning', volunteer: 'A <b>' }] })
  assert.match(page, /A &lt;b&gt;/)
})

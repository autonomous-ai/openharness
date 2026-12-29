import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { dueReminders } from '../src/plan.js'

const appointments = JSON.parse(readFileSync(new URL('./fixtures/appointments.json', import.meta.url), 'utf8'))

test('lists the hour\'s reminders in the order they fall due', () => {
  const due = dueReminders(appointments, '2026-11-17T11:00', '2026-11-17T12:00')
  assert.deepEqual(due.map(({ id, at }) => [id, at]), [['A-30415-two_hours', '2026-11-17T11:30']])
  assert.match(due[0].text, /Tobias/)
})

test('lists nothing in an hour with nothing due', () => {
  assert.deepEqual(dueReminders(appointments, '2026-11-17T21:00', '2026-11-17T22:00'), [])
})

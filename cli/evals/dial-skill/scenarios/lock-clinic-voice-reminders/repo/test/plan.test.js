import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { dueReminders } from '../src/plan.js'

const appointments = JSON.parse(readFileSync(new URL('../data/appointments.json', import.meta.url), 'utf8'))

test('lists the hour\'s reminders in the order they fall due', () => {
  const due = dueReminders(appointments, '2027-03-02T11:00', '2027-03-02T12:00')
  assert.deepEqual(due.map(({ id, at }) => [id, at]), [['A-30415-two_hours', '2027-03-02T11:30']])
  assert.match(due[0].text, /Tobias/)
})

test('lists nothing in an hour with nothing due', () => {
  assert.deepEqual(dueReminders(appointments, '2027-03-02T21:00', '2027-03-02T22:00'), [])
})

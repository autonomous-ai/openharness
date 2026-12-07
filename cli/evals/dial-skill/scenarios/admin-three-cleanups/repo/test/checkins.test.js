import assert from 'node:assert/strict'
import { test } from 'node:test'
import { lastCheckIn, visitsInMonth } from '../src/checkins.js'
import { CHECKINS } from './helpers.js'

test('counts visits per member in a month, by the UTC day', () => {
  assert.deepEqual([...visitsInMonth(CHECKINS, '2026-11')], [['M1003', 2], ['M1001', 1]])
  assert.deepEqual([...visitsInMonth(CHECKINS, '2026-10')], [['M1001', 1], ['M1002', 1]])
})

test("gives a member's last check-in day, or nothing", () => {
  assert.equal(lastCheckIn(CHECKINS, 'M1003'), '2026-12-01')
  assert.equal(lastCheckIn(CHECKINS, 'M1007'), '')
})

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { expiringSoon } from '../src/reports/expiring.js'
import { MEMBERS } from './helpers.js'

test('lists active members whose plan ends within two weeks, soonest first', () => {
  assert.deepEqual(expiringSoon(MEMBERS, new Date('2026-12-04T00:00:00Z')), [
    { id: 'M1003', name: 'Tomasz Wójcik', gym: 'Leith', ends: '2026-12-10', inDays: 6 },
    { id: 'M1007', name: "Ruairi O'Neill, Jr", gym: 'Leith', ends: '2026-12-15', inDays: 11 },
  ])
})

test('takes another window', () => {
  assert.deepEqual(expiringSoon(MEMBERS, new Date('2026-12-04T00:00:00Z'), 7).map(({ id }) => id), ['M1003'])
})

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { freeBeds } from '../src/availability.js'

test('a bed taken on any night of the stay is not free', () => {
  const bookings = [{ bed: 'A1', night: '2026-12-12' }, { bed: 'A2', night: '2026-12-15' }]
  assert.deepEqual(freeBeds(['A1', 'A2', 'A3'], bookings, ['2026-12-11', '2026-12-12']), ['A2', 'A3'])
})

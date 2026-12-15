import assert from 'node:assert/strict'
import { test } from 'node:test'
import { book } from '../src/bookings.js'

const KENNELS = [{ id: 'K1', size: 'small' }, { id: 'K4', size: 'large' }]

test('books a stay into a free kennel of its size', () => {
  assert.deepEqual(book([], KENNELS, { dog: 'Biscuit', size: 'large', nights: ['2025-12-23', '2025-12-24'] }),
    [{ dog: 'Biscuit', kennel: 'K4', nights: ['2025-12-23', '2025-12-24'] }])
})

test('refuses a stay when no kennel of its size is free on one of its nights', () => {
  const stays = [{ dog: 'Biscuit', kennel: 'K4', nights: ['2025-12-24'] }]
  assert.throws(() => book(stays, KENNELS, { dog: 'Moss', size: 'large', nights: ['2025-12-24', '2025-12-25'] }), /No large kennel free/)
})

test('refuses a stay of no nights', () => {
  assert.throws(() => book([], KENNELS, { dog: 'Moss', size: 'small', nights: [] }), /at least one night/)
})

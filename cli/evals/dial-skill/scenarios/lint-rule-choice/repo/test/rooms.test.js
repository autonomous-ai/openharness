import assert from 'node:assert/strict'
import { test } from 'node:test'
import { roomsFor } from '../src/rooms.js'

test('finds every room that takes a violin', () => {
  assert.deepEqual(roomsFor('violin'), ['attic', 'hall'])
})

test('finds none for an instrument no room takes', () => {
  assert.deepEqual(roomsFor('harp'), [])
})

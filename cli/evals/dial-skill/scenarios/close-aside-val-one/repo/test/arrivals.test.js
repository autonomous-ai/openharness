import assert from 'node:assert/strict'
import { test } from 'node:test'
import { arrivals } from '../src/arrivals.js'

test('a cottage has a line with its party, its guests and when they come', () => {
  const sheet = arrivals([{ cottage: 'Teal', party: 'Marsh', guests: 3, doubles: 1, singles: 1, dogs: 0, from: '17:00' }])
  assert.match(sheet, /^Teal\s+Marsh\s+3\s+17:00/m)
})

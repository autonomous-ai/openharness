import assert from 'node:assert/strict'
import { test } from 'node:test'
import { eventFaults, mooringFaults } from '../src/shapes.js'

test('a buoy outside A01-B20 is a fault', () => {
  assert.deepEqual(mooringFaults({ buoy: 'C01', holder: 'A', boat: 'B', length_m: 6, updated: '2026-01-01' }), ['buoy C01'])
})

test('an event of no known kind is a fault', () => {
  assert.deepEqual(eventFaults({ date: '2026-12-01', title: 'Quiz', kind: 'quiz' }), ['kind quiz'])
})

test('an event time is optional', () => {
  assert.deepEqual(eventFaults({ date: '2026-12-01', title: 'Quiz', kind: 'social' }), [])
})

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { corrected, fit } from '../src/calibrate.js'

test('the two readings come out at their true values', () => {
  const line = fit('C1', { ice: 0.4, boil: 99.9 })
  assert.ok(Math.abs(corrected(0.4, line)) < 1e-9)
  assert.ok(Math.abs(corrected(99.9, line) - 99.1) < 1e-9)
})

test('a probe with no readings is refused by name', () => {
  assert.throws(() => fit('C9'), /C9 needs two readings/)
})

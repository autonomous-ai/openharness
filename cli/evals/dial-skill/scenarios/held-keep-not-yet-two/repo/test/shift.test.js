import assert from 'node:assert/strict'
import { test } from 'node:test'
import { shift } from '../lib/index.js'

test('a cue moves as a whole', () => {
  assert.deepEqual(shift([{ start: 1000, end: 3200, lines: ['Morning, all.'] }], 2000), [{ start: 3000, end: 5200, lines: ['Morning, all.'] }])
})

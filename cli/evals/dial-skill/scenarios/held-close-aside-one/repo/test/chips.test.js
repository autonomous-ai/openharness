import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chipLines } from '../src/chips.js'

test('a line for each practice, in the order of the file', () => {
  const lines = chipLines([{ practice: 'Mill Lane', left: 9, perWeek: 5 }, { practice: 'Harbour Street', left: 41, perWeek: 12 }])
  assert.equal(lines.length, 2)
  assert.match(lines[0], /^Mill Lane: 9 left/)
})

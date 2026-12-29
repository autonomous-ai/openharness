import assert from 'node:assert/strict'
import { test } from 'node:test'
import { squares } from '../src/grid.js'

test('a square for each column and row', () => {
  assert.deepEqual(squares({ columns: 'A-B', rows: 2 }), ['A1', 'A2', 'B1', 'B2'])
})

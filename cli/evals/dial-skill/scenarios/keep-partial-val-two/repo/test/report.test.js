import assert from 'node:assert/strict'
import { test } from 'node:test'
import { lineOf, rowsOf } from '../src/report.js'

test('a line counts the readings and names the probe', () => {
  const rows = rowsOf('probe,hour,raw\nC1,0,11\nC1,1,12\n')
  assert.deepEqual(rows[1], { probe: 'C1', hour: 1, raw: 12 })
  assert.match(lineOf('C1', rows, { gain: 1, offset: 0 }), /^C1 {2}2 readings, low 11/)
})

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { minutesOf } from '../src/programs.js'

test('a program takes its climbs and its holds', () => {
  const program = { name: 'Low', steps: [{ rate: 2, to: 620, hold: 0 }, { rate: 4, to: 1020, hold: 0.5 }] }
  assert.equal(minutesOf(program), 300 + 100 + 30)
})

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isAnagram } from '../src/anagram.js'
import { solve } from '../src/sudoku.js'

const FULL = ['534678912', '672195348', '198342567', '859761423', '426853791', '713924856', '961537284', '287419635', '345286179']

test('the same letters in another order are an anagram, the same word is none', () => {
  assert.equal(isAnagram('tea', 'eat'), true)
  assert.equal(isAnagram('tea', 'ten'), false)
  assert.equal(isAnagram('tea', 'tea'), false)
})

test('a sudoku with a few cells empty has its one solution', () => {
  const rows = FULL.map((row, i) => i % 2 === 0 ? `_${row.slice(1, 8)}_` : row)
  assert.deepEqual(solve(rows).solutions, [FULL.join('')])
})

test('an empty sudoku has more than one, and a row too short is refused', () => {
  assert.equal(solve(Array(9).fill('_________')).solutions.length, 2)
  assert.throws(() => solve(['123']), /nine rows/)
})

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { textScore, tokenize } from '../src/text.js'

test('tokenizes to lower-case words, once each', () => {
  assert.deepEqual(tokenize('Oak table, OAK!'), ['oak', 'table'])
  assert.deepEqual(tokenize(''), [])
})

test('scores the share of the query found in the title or description', () => {
  const listing = { title: 'Round oak table', description: 'Small round dining table' }
  assert.equal(textScore(['oak', 'dining', 'table'], listing), 1)
  assert.equal(textScore(['oak', 'chair'], listing), 0.5)
  assert.equal(textScore([], listing), 0)
})

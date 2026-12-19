import assert from 'node:assert/strict'
import { test } from 'node:test'
import { stops, toType } from '../src/batch.js'

const words = 'one two three four five six seven eight nine ten'.split(' ')

test('a batch is the tapes with no transcript at all', () => {
  assert.deepEqual(toType({ tapes: [{ id: 1, transcript: 'none' }, { id: 2, transcript: 'paper' }, { id: 3, transcript: 'file' }] }).map(({ id }) => id), [1])
})

test('it stops until the price is agreed and the words are there', () => {
  assert.match(stops({ words, agreed: null }, '10.00'), /not said yes to £10.00/)
  assert.match(stops({ words, agreed: '9.00' }, '10.00'), /not said yes/)
  assert.match(stops({ words: [], agreed: '10.00' }, '10.00'), /ten words/)
  assert.equal(stops({ words, agreed: '10.00' }, '10.00'), null)
})

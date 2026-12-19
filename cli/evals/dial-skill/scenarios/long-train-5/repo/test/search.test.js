import assert from 'node:assert/strict'
import { test } from 'node:test'
import { search } from '../src/search.js'

const tapes = [{ id: 'a-01', speaker: 'Nan Cuthill', note: 'Songs of the shed' }, { id: 'a-02', speaker: 'Rab Lorne', note: 'What Nan said' }]

test('finds a word in a speaker and in a note', () => {
  assert.deepEqual(search(tapes, 'Nan').map(({ id }) => id), ['a-01', 'a-02'])
  assert.deepEqual(search(tapes, 'shed').map(({ id }) => id), ['a-01'])
})

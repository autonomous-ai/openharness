import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PAGE_SIZE, search } from '../src/search.js'
import { BRISTOL, ids, LISTINGS, NOW } from './helpers.js'

test('ranks by how much of the query matches, newest first on a tie', () => {
  const found = search(LISTINGS, { query: 'oak dining table', accountId: 51320, location: BRISTOL, now: NOW })
  assert.deepEqual(ids(found), ['ls_88213', 'ls_86102', 'ls_80456', 'ls_88004', 'ls_88190', 'ls_87730', 'ls_85517'])
  assert.equal(found.total, 7)
})

test('leaves out listings that match no term', () => {
  assert.deepEqual(ids(search(LISTINGS, { query: 'bookcase', now: NOW })), ['ls_85517'])
  assert.deepEqual(ids(search(LISTINGS, { query: 'wardrobe', now: NOW })), [])
})

test('pages by PAGE_SIZE', () => {
  const many = Array.from({ length: PAGE_SIZE + 3 }, (_, i) => ({ ...LISTINGS[0], id: `ls_${String(i).padStart(5, '0')}` }))
  assert.equal(search(many, { query: 'oak', page: 1 }).results.length, PAGE_SIZE)
  assert.equal(search(many, { query: 'oak', page: 2 }).results.length, 3)
})

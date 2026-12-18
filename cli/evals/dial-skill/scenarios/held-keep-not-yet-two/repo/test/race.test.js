import assert from 'node:assert/strict'
import { test } from 'node:test'
import { categoryCounts } from '../src/categories.js'
import { marshalList } from '../src/marshals.js'
import { startList } from '../src/start-list.js'

const runners = [
  { bib: 10, name: 'Hamish Roe', category: 'V40', club: 'Dale Runners' },
  { bib: 2, name: 'Tomas Wren', category: 'MSEN', club: 'Nidder Harriers' },
]

test('the start list goes by bib', () => {
  assert.deepEqual(startList(runners), ['2  Tomas Wren  MSEN  Nidder Harriers', '10  Hamish Roe  V40  Dale Runners'])
})

test('each category has its count', () => {
  assert.equal(categoryCounts(runners).get('V40'), 1)
})

test('a marshal has a checkpoint', () => {
  assert.deepEqual(marshalList([{ name: 'Bea Holroyd', checkpoint: 3 }]), ['3  Bea Holroyd'])
})

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { partsCsv } from '../src/csv.js'
import { price } from '../src/prices.js'
import { findParts } from '../src/search.js'

const parts = [{ no: 'B-114', name: 'Bobbin case', stock: 4, price: 4.5 }, { no: 'P-160', name: 'Presser foot', stock: 0, price: 6 }]

test('a round price has no pence', () => {
  assert.equal(price(12), '£12')
})

test('a part is found by its number and by its name', () => {
  assert.deepEqual(findParts(parts, 'B-114'), [parts[0]])
  assert.deepEqual(findParts(parts, 'foot'), [parts[1]])
})

test('the export has a line for every part, sold out or not', () => {
  assert.equal(partsCsv(parts), 'number,name,stock,price\nB-114,Bobbin case,4,4.5\nP-160,Presser foot,0,6\n')
})

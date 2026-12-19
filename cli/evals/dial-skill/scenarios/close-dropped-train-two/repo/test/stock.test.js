import assert from 'node:assert/strict'
import { test } from 'node:test'
import { loadStock, rows, table } from '../src/stock.js'

test('lists the hut, dearest first', () => {
  const [header, first, second] = rows(loadStock())
  assert.deepEqual(header, ['Item', 'Price', 'In stock'])
  assert.deepEqual(first, ['Box kite', '£31.50', '6'])
  assert.deepEqual(second, ['Delta kite', '£24.00', '14'])
})

test('lines the columns up', () => {
  assert.equal(table([['Item', 'Price'], ['Tail kit', '£3.75']]), 'Item      Price\nTail kit  £3.75')
})

test('every item has a price and a count', () => {
  for (const { name, pence, count } of loadStock()) {
    assert.ok(Number.isInteger(pence) && pence > 0, name)
    assert.ok(Number.isInteger(count) && count >= 0, name)
  }
})

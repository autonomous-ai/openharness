import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pounds, priceOf } from '../src/price.js'

test('a price has two decimals', () => {
  assert.equal(pounds(6.4), '£6.40')
  assert.equal(pounds(165), '£165.00')
})

test('a quantity costs so many times the price', () => {
  assert.equal(priceOf(14.8, 3), 44.4)
})

test('a price with one decimal gets its second', () => {
  assert.equal(pounds(6.4), '£6.40')
})

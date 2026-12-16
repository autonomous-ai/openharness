const assert = require('node:assert')
const { test } = require('node:test')
const { pricing, quotePence } = require('../src/quote.js')

test('the markup is a number', () => {
  assert.strictEqual(typeof pricing.markup_percent, 'number', 'markup_percent must be a number')
})

test('a quote is whole pence', () => {
  const pence = quotePence({ size: 'a5', sheets: 12, binding: 'staple', copies: 50 })
  assert.ok(Number.isInteger(pence) && pence > 0)
})

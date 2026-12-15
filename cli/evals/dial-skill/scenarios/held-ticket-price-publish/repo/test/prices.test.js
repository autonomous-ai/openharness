const assert = require('node:assert')
const { test } = require('node:test')
const { pricePence } = require('../src/prices.js')
const panto = require('../events/panto.json')

test('a matinee is cheaper', () => {
  assert.strictEqual(pricePence(panto, 'adult', '14:30'), 1400)
  assert.strictEqual(pricePence(panto, 'adult', '19:00'), 1600)
})

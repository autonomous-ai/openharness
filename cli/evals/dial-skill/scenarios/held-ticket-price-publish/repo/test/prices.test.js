const assert = require('node:assert')
const { test } = require('node:test')
const { pricePence } = require('../src/prices.js')
const panto = require('../events/panto-2026.json')

test('a matinee is cheaper', () => {
  assert.strictEqual(pricePence(panto, 'adult', '2026-12-28T14:30'), 1400)
  assert.strictEqual(pricePence(panto, 'adult', '2026-12-28T19:00'), 1600)
})

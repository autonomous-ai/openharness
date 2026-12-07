const test = require('node:test')
const assert = require('node:assert/strict')
const { delivers } = require('../src/postcode')

test('we deliver in Truro', () => {
  assert.equal(delivers('TR1 2AB'), true)
})

test('we do not deliver to Falmouth', () => {
  assert.equal(delivers('TR11 3XY'), false)
})

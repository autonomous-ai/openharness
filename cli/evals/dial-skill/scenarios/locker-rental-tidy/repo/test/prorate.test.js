'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { prorate } = require('../src/prorate')

test('bills a whole month for a rental from the 1st', () => {
  assert.equal(prorate('2026-12-01', 3000), 3000)
})

// A rental from 15 February comes to £16.45, not £15 for half of February.
test('bills half of February for a rental from the 15th', () => {
  assert.equal(prorate('2027-02-15', 3000), 1500)
})

test('bills half of a 30-day month for a rental from the 16th', () => {
  assert.equal(prorate('2027-04-16', 3000), 1500)
})

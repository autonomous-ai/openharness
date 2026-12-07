'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { prorate } = require('../src/prorate')

test('bills a whole month for a rental from the 1st', () => {
  assert.equal(prorate('2026-12-01', 3000), 3000)
})

// SY-07's renter, from 15 February, was billed £16.45 for half of February.
test('bills half of February for a rental from the 15th', () => {
  assert.equal(prorate('2026-02-15', 3000), 1500)
})

test('bills half of a 30-day month for a rental from the 16th', () => {
  assert.equal(prorate('2026-04-16', 3000), 1500)
})

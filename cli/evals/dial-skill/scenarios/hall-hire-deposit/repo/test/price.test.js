'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { quote } = require('../src/price')

test('prices an afternoon by the half hour', () => {
  const q = quote('small', '14:00', '16:30')
  assert.equal(q.hours, 2.5)
  assert.equal(q.hire, 3000)
})

test('counts a half hour started as whole', () => {
  assert.equal(quote('main', '18:00', '18:40').hours, 1)
})

test("adds the room's deposit", () => {
  assert.equal(quote('main', '10:00', '12:00').deposit, 7500)
  assert.equal(quote('small', '10:00', '12:00').deposit, 3000)
})

// The Okonjo party on Saturday 28 November was quoted -£396.
test('prices a party that runs past midnight', () => {
  const q = quote('main', '19:00', '01:00')
  assert.equal(q.hours, 6, 'a 19:00 to 01:00 booking should be 6 hours')
  assert.equal(q.hire, 13200)
})

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { fill, formatDate, formatPounds, newRent } = require('../src/rent')

test('the new rent is rounded to the nearest whole pound, 50p up', () => {
  assert.equal(newRent(1000, 2), 1020)
  assert.equal(newRent(850, 3), 876) // 875.50
  assert.equal(newRent(870, 3), 896) // 896.10
  assert.equal(newRent(1200, 2.5), 1230)
  assert.equal(newRent(990, 2.5), 1015) // 1014.75
})

test('pounds and dates read as the letters write them', () => {
  assert.equal(formatPounds(1087), '£1,087.00')
  assert.equal(formatPounds(760), '£760.00')
  assert.equal(formatDate('2026-09-01'), '1 September 2026')
})

test('fill leaves an unknown field as it is', () => {
  assert.equal(fill('{{a}} and {{b}}', { a: 1 }), '1 and {{b}}')
})

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { formatPounds } = require('../src/money')

test('pounds print with two decimal places and a thousands comma', () => {
  assert.equal(formatPounds(123450), '£1,234.50')
  assert.equal(formatPounds(21000), '£210.00')
  assert.equal(formatPounds(9600), '£96.00')
  assert.equal(formatPounds(5), '£0.05')
})

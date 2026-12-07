'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { formatPhone } = require('../src/phone')

// Reported at the counter: the board printed CB-2291's number as 412 555 019, and the customer was never reached.
test('keeps the leading zero', () => {
  assert.equal(formatPhone('0412 555 019'), '0412 555 019')
})

test('groups a number typed without spaces', () => {
  assert.equal(formatPhone('0398117204'), '0398 117 204')
})

test('prints nothing for a job with no number', () => {
  assert.equal(formatPhone(null), '')
})

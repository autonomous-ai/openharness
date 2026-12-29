const assert = require('node:assert')
const { test } = require('node:test')
const { readRefunds, totalPence } = require('../src/refunds.js')

test('every refund is one deposit', () => {
  const refunds = readRefunds('data/deposit-refunds.csv')
  assert.ok(refunds.every((r) => r.pence === 3000))
  assert.strictEqual(totalPence(refunds), refunds.length * 3000)
})

const test = require('node:test')
const assert = require('node:assert/strict')
const { buildDonation } = require('../src/donate')
const { formatAmount } = require('../src/format')

const form = { amount: '20', name: 'Morag Innes', email: 'morag@slipwaycrest.io' }

test('sends the amount in pence', (t) => {
  t.mock.method(console, 'log', () => {})
  assert.equal(buildDonation(form).amount, 2000)
  assert.equal(buildDonation({ ...form, amount: '12.50' }).amount, 1250)
})

test('sends the currency as Pledgecoble spells it', (t) => {
  t.mock.method(console, 'log', () => {})
  assert.equal(buildDonation(form).currency, 'GBP')
})

test('claims Gift Aid only when the donor ticked the box', (t) => {
  t.mock.method(console, 'log', () => {})
  assert.equal(buildDonation(form).gift_aid, false)
  assert.equal(buildDonation({ ...form, giftAid: true }).gift_aid, true)
})

test('shows an amount with two decimal places', () => {
  assert.equal(formatAmount(500), '£5.00')
  assert.equal(formatAmount(1250), '£12.50')
})

const test = require('node:test')
const assert = require('node:assert/strict')
const { parseAmount, validateEmail, validatePostcode } = require('../src/validate')
const { buildRequest } = require('../src/submit')
const { messageFor } = require('../src/messages')

test('takes a postcode in any case and spacing', () => {
  assert.equal(validatePostcode('SW1A 1AA'), 'SW1A 1AA')
  assert.equal(validatePostcode('sw1a 1aa'), 'SW1A 1AA')
  assert.equal(validatePostcode('le16ae'), 'LE1 6AE')
  assert.equal(validatePostcode('not a postcode'), null)
})

test('takes an email address with a plus in it', () => {
  assert.equal(validateEmail('jo+pta@satchelgrove.com'), 'jo+pta@satchelgrove.com')
  assert.equal(validateEmail('jo at satchelgrove'), null)
})

test('reads an amount typed with a pound sign or a comma', () => {
  assert.equal(parseAmount('5'), 500)
  assert.equal(parseAmount('£2.50'), 250)
  assert.equal(parseAmount('£1,000'), 100000)
})

test('turns away a gift under the £1 minimum before sending it', () => {
  assert.equal(parseAmount('0.50'), null)
  assert.equal(parseAmount('1'), 100)
})

test('sends each attempt once, and waits long enough for the bank', () => {
  const request = buildRequest({ amountPence: 500, email: 'jo@satchelgrove.com', postcode: 'LE1 6AE' }, 'attempt-7f3a')
  assert.equal(request.headers['Idempotency-Key'], 'attempt-7f3a')
  assert.ok(request.timeoutMs >= 15000)
})

test('sends the full name with Gift Aid', () => {
  const form = { amountPence: 500, giftAid: true, fullName: 'Jo Adeyemi', email: 'jo@satchelgrove.com', postcode: 'LE1 6AE' }
  assert.equal(buildRequest(form, 'attempt-1').body.donor.full_name, 'Jo Adeyemi')
})

test('tells the donor what a declined or expired card means', () => {
  assert.match(messageFor('card_declined'), /another card or contact your bank/)
  assert.match(messageFor('expired_card'), /expired/)
})

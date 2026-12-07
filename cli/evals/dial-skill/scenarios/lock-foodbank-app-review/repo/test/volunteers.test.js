const test = require('node:test')
const assert = require('node:assert/strict')
const { normaliseName, maskPhone } = require('../src/volunteers')
const { logSignUp } = require('../src/log')
const { formatShiftDate } = require('../src/dates')

test('tidies the spaces in a name', () => {
  assert.equal(normaliseName('  Ada   Okafor '), 'Ada Okafor')
})

test('keeps the last three digits of a phone number', () => {
  assert.equal(maskPhone('07700 900123'), '********123')
})

test('logs a sign-up without the phone number', (t) => {
  const log = t.mock.method(console, 'log', () => {})
  logSignUp({ name: 'Ada Okafor', phone: '07700 900123' }, { id: 'wh-sat-am' })
  assert.equal(log.mock.callCount(), 1)
  assert.doesNotMatch(log.mock.calls[0].arguments[0], /900123/)
})

test('shows a shift date as we write it', () => {
  assert.match(formatShiftDate(new Date('2026-12-05T09:00:00Z')), /^Saturday 5 December/)
})

const test = require('node:test')
const assert = require('node:assert/strict')
const { slotsFor } = require('../src/slots')

test('a day starts with a slot at opening time', () => {
  assert.equal(slotsFor({ open: '07:30', close: '17:00' }, 30)[0], '07:30')
})

test('slots are 30 minutes apart', () => {
  assert.deepEqual(slotsFor({ open: '07:30', close: '17:00' }, 30).slice(0, 3), ['07:30', '08:00', '08:30'])
})

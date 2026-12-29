const assert = require('node:assert/strict')
const { test } = require('node:test')
const { readData } = require('../src/data')
const { dueWithin } = require('../src/reminders')

test('lists the members whose renewal falls in the next 30 days, and no others', () => {
  const due = dueWithin(readData('members.csv'), new Date(2026, 11, 7), 30)
  assert.deepEqual(due.map((m) => m.id).sort(), ['M-0441', 'M-0446', 'M-0452'])
})

test('a renewal on the 30th day is due, one on the 31st is not', () => {
  const members = [{ id: 'A', renews_on: '06/01/2027' }, { id: 'B', renews_on: '07/01/2027' }]
  assert.deepEqual(dueWithin(members, new Date(2026, 11, 7), 30).map((m) => m.id), ['A'])
})

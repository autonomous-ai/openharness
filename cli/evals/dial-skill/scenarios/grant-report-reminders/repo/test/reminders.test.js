const assert = require('node:assert/strict')
const { test } = require('node:test')
const { daysBefore, schedule } = require('../src/reminders')

test('days before a due date are calendar days', () => {
  assert.equal(daysBefore('2027-01-15', 14), '2027-01-01')
  assert.equal(daysBefore('2027-01-15', 2), '2027-01-13')
  assert.equal(daysBefore('2026-10-27', 2), '2026-10-25')
  assert.equal(daysBefore('2028-03-01', 1), '2028-02-29')
})

test('the schedule lists each reminder day, earliest first', () => {
  const config = { reminders: [
    { grant: 'GTL-2', funder: 'B', report: 'final', due: '2027-05-01', days_before: [14, 2] },
    { grant: 'GTL-1', funder: 'A', report: 'interim', due: '2027-04-20', days_before: [14, 2] },
  ] }
  assert.deepEqual(schedule(config).map(({ grant, on }) => `${grant} ${on}`), ['GTL-1 2027-04-06', 'GTL-2 2027-04-17', 'GTL-1 2027-04-18', 'GTL-2 2027-04-29'])
})

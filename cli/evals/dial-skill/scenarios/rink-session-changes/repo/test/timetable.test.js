const assert = require('node:assert/strict')
const { test } = require('node:test')
const { DAYS, readSessions } = require('../src/sessions')
const { byDay } = require('../src/timetable')

test('the week runs Monday to Sunday', () => {
  const days = byDay(readSessions('2027-01').sessions).map(([day]) => day)
  assert.deepEqual(days, DAYS)
})

test("each day's sessions are in start order, drafts left out", () => {
  const sessions = [
    { day: 'Sunday', start: '13:00', end: '15:00', name: 'B' },
    { day: 'Sunday', start: '10:00', end: '12:00', name: 'A' },
    { day: 'Sunday', start: '19:00', end: '20:00', name: 'C', status: 'draft' },
  ]
  assert.deepEqual(byDay(sessions), [['Sunday', [sessions[1], sessions[0]]]])
})

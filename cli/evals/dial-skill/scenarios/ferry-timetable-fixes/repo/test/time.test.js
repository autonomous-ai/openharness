'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { addDays, dayLabel, formatTime } = require('../src/time')

// Reported by the harbour office: the website printed the first boat as 7:05, and the board at the slip says 07:05.
test('prints a time with two digits for the hour', () => {
  assert.equal(formatTime('07:05'), '07:05')
})

test('prints an afternoon time on the 24-hour clock', () => {
  assert.equal(formatTime('17:30'), '17:30')
})

test('heads a day with its weekday, date and month', () => {
  assert.equal(dayLabel('2026-12-11'), 'Fri 11 Dec')
})

test('counts days across the end of a month', () => {
  assert.equal(addDays('2026-12-31', 1), '2027-01-01')
})

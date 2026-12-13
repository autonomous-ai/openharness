'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { yearOf } = require('../src/dates')

test('reads a full date, a day and month, a month and a year', () => {
  assert.equal(yearOf('1953-06-02'), 1953)
  assert.equal(yearOf('14 August 1936'), 1936)
  assert.equal(yearOf('May 1923'), 1923)
  assert.equal(yearOf('1908'), 1908)
})

// docs/cataloguing.md: a date known roughly is written as it is known.
test('puts a circa date and a decade on the timeline', () => {
  assert.equal(yearOf('c. 1923'), 1923, 'c. 1923 should be on the timeline')
  assert.equal(yearOf('c.1931'), 1931, 'c.1931 should be on the timeline')
  assert.equal(yearOf('1950s'), 1950, '1950s should be on the timeline')
})

test('gives no year for a photo nobody can date', () => {
  assert.equal(yearOf(''), null)
  assert.equal(yearOf('not known'), null)
})

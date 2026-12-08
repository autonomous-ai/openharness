'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { ageText, parseAge } = require('../src/age')

test("reads a grown person's age in years", () => {
  assert.deepEqual(parseAge('73'), { value: 73, unit: 'years' })
  assert.deepEqual(parseAge('41 yrs'), { value: 41, unit: 'years' })
})

// docs/register-notes.md: a child under a year is written in months, weeks or days.
test("reads an infant's months, weeks and days", () => {
  assert.deepEqual(parseAge('3 mo'), { value: 3, unit: 'months' }, '3 mo should read as 3 months')
  assert.deepEqual(parseAge('5 mos'), { value: 5, unit: 'months' }, '5 mos should read as 5 months')
  assert.deepEqual(parseAge('10 wks'), { value: 10, unit: 'weeks' }, '10 wks should read as 10 weeks')
  assert.deepEqual(parseAge('2 days'), { value: 2, unit: 'days' }, '2 days should read as 2 days')
})

test('gives no age for inf. or a blank', () => {
  assert.equal(parseAge('inf.'), null)
  assert.equal(parseAge(''), null)
})

test("writes an age in the index's words", () => {
  assert.equal(ageText({ value: 73, unit: 'years' }), '73 years')
  assert.equal(ageText({ value: 1, unit: 'days' }), '1 day')
  assert.equal(ageText(null), '')
})

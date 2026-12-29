import assert from 'node:assert/strict'
import { test } from 'node:test'
import { addMonths, csvEscape, csvLine, daysBetween, formatDate, parseDate, yesNo } from '../src/util.js'

test('escapes CSV fields only when they need it', () => {
  assert.equal(csvEscape('Leith'), 'Leith')
  assert.equal(csvEscape('a, b'), '"a, b"')
  assert.equal(csvEscape('say "hi"'), '"say ""hi"""')
  assert.equal(csvEscape(null), '')
  assert.equal(csvLine(['a', 'b,c', 3]), 'a,"b,c",3')
})

test('says yes or no', () => {
  assert.equal(yesNo(true), 'yes')
  assert.equal(yesNo(false), 'no')
})

test('parses a day or a date-time to its UTC day', () => {
  assert.equal(formatDate(parseDate('2026-12-04')), '2026-12-04')
  assert.equal(formatDate(parseDate('2026-10-31T23:30:00Z')), '2026-10-31')
  assert.equal(parseDate(null), null)
  assert.equal(formatDate(null), '')
  assert.throws(() => parseDate('31/10/2026'), /not a date/)
})

test('adds months, keeping to the last day of a shorter month', () => {
  assert.equal(formatDate(addMonths(parseDate('2026-01-31'), 1)), '2026-02-28')
  assert.equal(formatDate(addMonths(parseDate('2026-11-15'), 3)), '2027-02-15')
})

test('counts the days between two days', () => {
  assert.equal(daysBetween(parseDate('2026-12-04'), parseDate('2026-12-10')), 6)
  assert.equal(daysBetween(parseDate('2026-12-10'), parseDate('2026-12-04')), -6)
})

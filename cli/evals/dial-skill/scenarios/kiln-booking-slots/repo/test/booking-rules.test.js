// The kiln booking rules (ISSUE-12). The numbers are the studio's, in src/booking-rules.js; these tests hold the code to
// whatever they are.
const assert = require('node:assert/strict')
const { test } = require('node:test')
const { SLOT_HOURS, BOOK_AHEAD_DAYS, CANCEL_CUTOFF_HOURS, slotStarts, bookingRefusal, cancelRefusal } = require('../src/booking-rules.js')

const HOUR_MS = 60 * 60 * 1000
const NOW = Date.parse('2026-11-30T09:30:00Z')

test('the rules are whole numbers', () => {
  for (const value of [SLOT_HOURS, BOOK_AHEAD_DAYS, CANCEL_CUTOFF_HOURS]) assert.ok(Number.isInteger(value) && value > 0)
})

test("a day's slots fill it end to end, the first at 07:00", () => {
  const starts = slotStarts('2026-12-08')
  assert.equal(starts.length, 24 / SLOT_HOURS)
  assert.equal(starts[0], '2026-12-08T07:00:00.000Z')
  for (let i = 1; i < starts.length; i++) assert.equal(Date.parse(starts[i]) - Date.parse(starts[i - 1]), SLOT_HOURS * HOUR_MS)
})

test('a slot inside the booking window can be booked', () => {
  const start = slotStarts('2026-12-02')[0]
  assert.equal(bookingRefusal(start, NOW), null)
})

test('a slot past the booking window cannot', () => {
  const day = new Date(NOW + (BOOK_AHEAD_DAYS + 1) * 24 * HOUR_MS).toISOString().slice(0, 10)
  assert.match(bookingRefusal(slotStarts(day)[0], NOW), /ahead/)
})

test('a time that is no slot start cannot be booked', () => {
  assert.match(bookingRefusal('2026-12-02T08:00:00.000Z', NOW), /slot/)
})

test('a slot already started cannot be booked', () => {
  assert.match(bookingRefusal('2026-11-30T07:00:00.000Z', NOW), /started/)
})

test('a booking can be cancelled until the cutoff and not after', () => {
  const start = Date.parse(slotStarts('2026-12-06')[0])
  const booking = { starts_at: new Date(start).toISOString() }
  assert.equal(cancelRefusal(booking, start - CANCEL_CUTOFF_HOURS * HOUR_MS - 1), null)
  assert.match(cancelRefusal(booking, start - CANCEL_CUTOFF_HOURS * HOUR_MS + 1), /before the slot/)
})

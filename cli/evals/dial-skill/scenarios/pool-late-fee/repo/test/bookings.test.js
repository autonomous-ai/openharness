import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fromLanebuoy } from '../src/bookings.js'
import { lanebuoyBooking } from './helpers.js'

test('a booking paid before its session is not late', () => {
  assert.equal(fromLanebuoy(lanebuoyBooking()).late, false)
})

test('a booking paid during its session is not late', () => {
  assert.equal(fromLanebuoy(lanebuoyBooking({ paid_at: '2026-12-10T07:40:00Z' })).late, false)
})

test('a booking paid after its session ended is late', () => {
  assert.equal(fromLanebuoy(lanebuoyBooking({ paid_at: '2026-12-10T09:30:00Z' })).late, true)
})

test('a booking not paid yet is not late yet', () => {
  assert.equal(fromLanebuoy(lanebuoyBooking({ paid_at: null })).late, false)
})

test('a cancelled booking says so', () => {
  assert.equal(fromLanebuoy(lanebuoyBooking({ status: 'cancelled' })).cancelled, true)
})

test('refuses what is not a booking', () => {
  assert.throws(() => fromLanebuoy({ object: 'list' }), /not a Lanebuoy booking/)
})

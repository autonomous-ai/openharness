import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CLINICS, clinicById } from '../src/clinics.js'
import { freeSlots } from '../src/slots.js'

const north = clinicById('clin_north')

test('a weekday has 15-minute slots from opening to closing', () => {
  const slots = freeSlots(north, '2027-01-04', [])
  assert.equal(slots[0].time, '08:30')
  assert.equal(slots.at(-1).time, '17:45')
  assert.equal(slots.length, 38)
})

test('a Sunday has no slots', () => {
  assert.deepEqual(freeSlots(north, '2027-01-03', []), [])
})

test('Eastfield is closed on Saturdays', () => {
  assert.deepEqual(freeSlots(clinicById('clin_eastfield'), '2027-01-09', []), [])
  assert.equal(CLINICS.length, 3)
})

test('a slot stays free until every room is booked', () => {
  const booked = Array.from({ length: 3 }, () => ({ clinic: 'clin_north', date: '2027-01-04', time: '08:30', status: 'booked' }))
  assert.equal(freeSlots(north, '2027-01-04', booked.slice(0, 2))[0].rooms_left, 1)
  assert.equal(freeSlots(north, '2027-01-04', booked)[0].time, '08:45')
})

test('cancelled appointments free their slot', () => {
  const cancelled = Array.from({ length: 3 }, () => ({ clinic: 'clin_north', date: '2027-01-04', time: '08:30', status: 'cancelled' }))
  assert.equal(freeSlots(north, '2027-01-04', cancelled)[0].time, '08:30')
})

test('a date that is not YYYY-MM-DD is refused', () => {
  assert.throws(() => freeSlots(north, '4 Jan', []), { status: 400 })
})

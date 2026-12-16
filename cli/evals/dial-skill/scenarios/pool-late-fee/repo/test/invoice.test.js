import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fromLanebuoy } from '../src/bookings.js'
import { SESSION_PENCE } from '../src/fees.js'
import { invoiceLines, invoiceTotal } from '../src/invoice.js'
import { lanebuoyBooking } from './helpers.js'

test('a booking is one line: its lane for an hour', () => {
  assert.deepEqual(invoiceLines(fromLanebuoy(lanebuoyBooking())), [{ label: 'Lane 3, one hour', pence: SESSION_PENCE }])
})

test('a cancelled booking is not charged', () => {
  assert.deepEqual(invoiceLines(fromLanebuoy(lanebuoyBooking({ status: 'cancelled' }))), [])
})

test('adds up the lines', () => {
  assert.equal(invoiceTotal([{ label: 'a', pence: 600 }, { label: 'b', pence: 250 }]), 850)
})

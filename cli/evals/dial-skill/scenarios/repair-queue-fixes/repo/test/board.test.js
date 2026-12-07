'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { buildBoard } = require('../src/board')

const now = new Date('2026-12-04T08:30:00Z')
const job = (ticket, checkedIn, extra = {}) => ({
  id: `job_${ticket}`, ticket_no: ticket, status: 'checked_in', hold_reason: null, checked_in_at: checkedIn, ready_at: null,
  customer: { name: 'Test Rider', phone: null }, bike: { make: 'Fernhill', model: 'City 7', colour: 'black' }, work_summary: 'Service',
  ...extra,
})

test('lists jobs oldest check-in first', () => {
  const rows = buildBoard([job('CB-3', '2026-12-02T09:00:00Z'), job('CB-1', '2026-11-30T09:00:00Z'), job('CB-2', '2026-12-01T09:00:00Z')], now)
  assert.deepEqual(rows.map((row) => row.ticket), ['CB-1', 'CB-2', 'CB-3'])
})

test('labels a job on hold with its reason', () => {
  const [row] = buildBoard([job('CB-1', '2026-11-30T09:00:00Z', { status: 'on_hold', hold_reason: 'awaiting_approval' })], now)
  assert.equal(row.status, 'On hold, waiting for quote OK')
})

test('shows how long a ready bike has been ready', () => {
  const [row] = buildBoard([job('CB-1', '2026-11-30T09:00:00Z', { status: 'ready', ready_at: '2026-12-02T08:00:00Z' })], now)
  assert.equal(row.status, 'Ready 2d')
})

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sendDigest } from '../src/jobs/nightly-digest.js'
import { qm } from '../src/lib/analytics.js'

const ORDERS = [
  { id: 'ord_1', paidAt: '2026-11-30T08:12:00Z', totalCents: 650 },
  { id: 'ord_2', paidAt: '2026-11-30T21:40:00Z', totalCents: 1300 },
  { id: 'ord_3', paidAt: '2026-11-29T23:59:00Z', totalCents: 450 },
]

test("the digest counts the day's orders and leaves nothing queued", async () => {
  assert.deepEqual(await sendDigest(ORDERS, '2026-11-30'), { day: '2026-11-30', orders: 2, revenueCents: 1950 })
  assert.deepEqual(qm.pending(), [])
})

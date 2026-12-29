import assert from 'node:assert/strict'
import { test } from 'node:test'
import { findLateParcels } from '../src/jobs/late-parcels.js'
import { shopWith } from './helpers.js'

test('lists parcels in transit past their date, oldest date first', async () => {
  assert.deepEqual(await findLateParcels(shopWith([]), '2026-12-10'), [
    { ref: 'TC-2047', tracking_no: 'PB4185513875', eta: '2026-12-08' },
    { ref: 'TC-2041', tracking_no: 'PB4185509214', eta: '2026-12-09' },
  ])
})

test('a parcel due today is not late yet', async () => {
  assert.deepEqual(await findLateParcels(shopWith([]), '2026-12-08'), [])
})

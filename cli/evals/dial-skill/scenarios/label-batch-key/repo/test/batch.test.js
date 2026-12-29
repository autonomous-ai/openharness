import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildBatch } from '../src/batch.js'

const from = { name: 'Ostler Hive Fulfillment', city: 'Portland', state: 'OR', country: 'US' }
const to = { name: 'Ada Brook', city: 'Salem', state: 'OR', country: 'US' }
const order = (id, status, items, express = false) => ({ id, status, express, ship_to: to, items })
const one = [{ quantity: 1, weight_oz: 4 }]

test('takes only the orders ready to ship', () => {
  const batch = buildBatch([order('A', 'ready', one), order('B', 'held', one), order('C', 'shipped', one)], { from, format: 'pdf_4x6' })
  assert.deepEqual(batch.shipments.map((s) => s.reference), ['A'])
})

test('weighs a parcel in whole ounces, rounded up', () => {
  const batch = buildBatch([order('A', 'ready', [{ quantity: 2, weight_oz: 5.1 }, { quantity: 1, weight_oz: 0.3 }])], { from, format: 'pdf_4x6' })
  assert.equal(batch.shipments[0].parcel.weight_oz, 11)
})

test('sends express orders priority and the rest ground', () => {
  const batch = buildBatch([order('A', 'ready', one, true), order('B', 'ready', one)], { from, format: 'zpl' })
  assert.deepEqual(batch.shipments.map((s) => s.service), ['priority', 'ground'])
})

test('names the batch by its day', () => {
  const batch = buildBatch([], { from, format: 'pdf_4x6', date: new Date('2026-03-09T07:30:00Z') })
  assert.equal(batch.reference, 'ostlerhive-2026-03-09')
  assert.equal(batch.label_format, 'pdf_4x6')
})

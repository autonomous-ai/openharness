'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { receiptFor } = require('../src/receipts')

const donation = (donor, lines) => ({
  id: 'don_1', receipt_no: 'LH-100', received_at: '2026-12-03T10:22:00Z', donor, lines, weight_kg: 8.4,
})

test('thanks the donor and counts what they gave', () => {
  const text = receiptFor(donation({ name: 'Ada Rowe', kind: 'person' }, [{ item: 'itm_1', name: 'Rice 1kg', count: 2 }, { item: 'itm_2', name: 'UHT milk 1L', count: 6 }]))
  assert.equal(text.split('\n')[1], 'Thank you, Ada Rowe, for your gift on 3 Dec: 8 items, 8.4 kg.')
})

test('thanks a drop-off with no name as a friend of the food bank', () => {
  const text = receiptFor(donation(null, [{ item: 'itm_1', name: 'Rice 1kg', count: 1 }]))
  assert.match(text, /Thank you, a friend of the food bank, for your gift on 3 Dec: 1 item, 8\.4 kg\./)
})

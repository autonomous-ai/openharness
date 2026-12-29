'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { lowStock } = require('../src/stock')

const item = (sku, onHand, reorderLevel) => ({
  id: `itm_${sku}`, sku, name: `Item ${sku}`, category: 'tins', unit: 'tin', on_hand: onHand, reorder_level: reorderLevel,
  best_before: null, updated_at: '2026-12-04T10:00:00Z',
})

test('lists items under their reorder level, the emptiest shelf first', () => {
  const rows = lowStock([item('A', 30, 20), item('B', 8, 20), item('C', 2, 10)])
  assert.deepEqual(rows.map((row) => row.sku), ['C', 'B'])
})

test('never lists an item with no reorder level', () => {
  assert.deepEqual(lowStock([item('A', 0, 0)]), [])
})

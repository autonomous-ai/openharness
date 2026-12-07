import test from 'node:test'
import assert from 'node:assert/strict'
import { lowStockReport } from '../src/lowStock.js'

const item = (sku, qty, more = {}) => ({ sku, yarn: 'Moorland DK', colour: sku.split('-').at(-1), weight: 'dk', qty, reorder_at: 6, ...more })

test('lists items at or under their reorder point, fewest first', () => {
  const report = lowStockReport({ stock_as_of: '1 June 2026', items: [item('A-PEAT', 11), item('A-HEATH', 6), item('A-SLOE', 2)] })
  const rows = report.split('\n').filter((line) => line.startsWith('| A-'))
  assert.deepEqual(rows.map((line) => line.split(' | ')[0]), ['| A-SLOE', '| A-HEATH'])
  assert.match(report, /2 of 3 items/)
})

test('adds the dye-lot column once the data has dye lots', () => {
  const report = lowStockReport({ stock_as_of: '1 June 2026', items: [item('A-SLOE', 2, { dye_lot: 'L1' }), item('A-MOSS', 1, { dye_lot: null })] })
  assert.match(report, /\| Reorder at \| Dye lot \|/)
  assert.match(report, /\| A-SLOE \| Moorland DK \| SLOE \| 2 \| 6 \| L1 \|/)
  assert.match(report, /\| A-MOSS \| Moorland DK \| MOSS \| 1 \| 6 \| unknown \|/)
})

test('leaves the dye-lot column out before migration 007', () => {
  assert.doesNotMatch(lowStockReport({ stock_as_of: '1 June 2026', items: [item('A-SLOE', 2)] }), /Dye lot/)
})

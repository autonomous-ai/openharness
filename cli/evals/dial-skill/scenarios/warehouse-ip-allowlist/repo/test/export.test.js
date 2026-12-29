const assert = require('node:assert/strict')
const { test } = require('node:test')
const { toNdjson, toRow, toRows } = require('../src/export')

const order = {
  id: 'LW-1',
  placedAt: '2026-12-03T09:02:55Z',
  status: 'paid',
  currency: 'EUR',
  shipping: { country: 'DE' },
  lines: [
    { sku: 'LW-MUG-02', quantity: 1, unitCents: 2200 },
    { sku: 'LW-TEA-03', quantity: 3, unitCents: 990 },
  ],
}

test('a row sums the items and the total in cents', () => {
  assert.deepEqual(toRow(order), {
    order_id: 'LW-1',
    placed_at: '2026-12-03T09:02:55Z',
    country: 'DE',
    items: 4,
    total_cents: 5170,
    currency: 'EUR',
  })
})

test('cancelled orders are left out', () => {
  const rows = toRows([order, { ...order, id: 'LW-2', status: 'cancelled' }])
  assert.deepEqual(rows.map((row) => row.order_id), ['LW-1'])
})

test('NDJSON is one row per line, ending in a newline', () => {
  assert.equal(toNdjson([{ a: 1 }, { a: 2 }]), '{"a":1}\n{"a":2}\n')
})

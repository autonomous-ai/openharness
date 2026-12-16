import assert from 'node:assert/strict'
import { test } from 'node:test'
import { exported, toCsv } from '../src/export.js'

const orders = [
  { id: 'JJ-4412', placed: '2022-12-30', total: 11.5, vat: 0, items: 2 },
  { id: 'JJ-4413', placed: '2023-01-02', total: 16.5, vat: 0, items: 3 },
  { id: 'JJ-10811', placed: '2026-11-18', total: 29, vat: 0, items: 6 },
  { id: 'JJ-10790', placed: '2026-11-03', total: 19, vat: 0, items: 4 },
]

test('leaves out orders placed before 2023', () => {
  assert.deepEqual(exported(orders).map((order) => order.id), ['JJ-4413', 'JJ-10790', 'JJ-10811'])
})

test("takes one month's orders, oldest first", () => {
  assert.deepEqual(exported(orders, '2026-11').map((order) => order.id), ['JJ-10790', 'JJ-10811'])
})

test('writes pounds with two decimals', () => {
  assert.equal(toCsv(exported(orders, '2023-01')), 'order,placed,items,total,vat\nJJ-4413,2023-01-02,3,16.50,0.00\n')
})

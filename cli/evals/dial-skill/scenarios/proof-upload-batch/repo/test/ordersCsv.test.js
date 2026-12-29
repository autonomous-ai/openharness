'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { parseOrdersCsv } = require('../src/ordersCsv')

const HEADER = 'order_no,customer,product,quantity,due'

test('reads a plain row', () => {
  assert.deepEqual(parseOrdersCsv(`${HEADER}\n1041,Ferncastle Bakery,flyers A5,500,2026-12-09\n`), [
    { orderNo: '1041', customer: 'Ferncastle Bakery', product: 'flyers A5', quantity: 500, due: '2026-12-09' },
  ])
})

// Order 1043 went to the press room with no product and no quantity: the shop quotes a name with a comma in it.
test('reads a quoted customer name with a comma in it', () => {
  assert.deepEqual(parseOrdersCsv(`${HEADER}\n1043,"Hale, Ward & Co",business cards,250,2026-12-09\n`), [
    { orderNo: '1043', customer: 'Hale, Ward & Co', product: 'business cards', quantity: 250, due: '2026-12-09' },
  ])
})

test('skips blank lines', () => {
  assert.equal(parseOrdersCsv(`${HEADER}\n\n1042,Ollerton Running Club,postcards,150,2026-12-10\n\n`).length, 1)
})

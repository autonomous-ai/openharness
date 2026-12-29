const assert = require('node:assert/strict')
const { test } = require('node:test')
const { toLedger } = require('../src/ledger')

const SALES = `sailing,time,route,class,tickets,amount
SL-110301,2026-11-03T07:15:00Z,harrow-point,adult,2,25.00
SL-110301,2026-11-03T07:15:00Z,harrow-point,child,1,6.25
SL-110304,2026-11-03T12:40:00Z,harrow-point,adult,1,12.50
SL-110307,2026-11-03T09:05:00Z,spinney-isle,adult,3,24.00
`

test('totals each route and fare class for the day', () => {
  assert.equal(toLedger(SALES), `day,route,fare_class,tickets,gross_gbp
2026-11-03,harrow-point,adult,3,37.50
2026-11-03,harrow-point,child,1,6.25
2026-11-03,spinney-isle,adult,3,24.00
`)
})

test('refuses a CSV that lacks a column the ledger needs', () => {
  assert.throws(() => toLedger('sailing,time,route\nSL-1,2026-11-03T07:15:00Z,harrow-point\n'), /missing column class, tickets, amount/)
})

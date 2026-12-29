const assert = require('node:assert/strict')
const { test } = require('node:test')
const { readCsv } = require('../src/data')
const { monthSummary } = require('../src/summary')

const rows = readCsv(`date,ref,member,description,fund,amount
2026-10-01,pay_a,M-1,2026-27 senior subscription,subs,180.00
2026-10-02,pay_b,M-2,Erg hire,hire,45.50
2026-10-03,pay_c,M-3,Winter Sculls entry,regatta,25.00
2026-10-04,pay_c,M-3,Winter Sculls entry (refund),regatta,-25.00
2026-10-31,,,Tallyhythe fees October,fees,-3.07
2026-11-01,pay_d,M-4,2026-27 student subscription,subs,90.00`)

test("totals a month's rows by fund, to the penny", () => {
  assert.deepEqual(monthSummary(rows, '2026-10'), { subs: 18000, hire: 4550, regatta: 0, fees: -307 })
})

test('leaves other months out', () => {
  assert.deepEqual(monthSummary(rows, '2026-11'), { subs: 9000 })
})

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { readRates } = require('../src/data')
const { billedLength, duesOf } = require('../src/dues')

const rates = readRates()
const entry = { berth: 'P-01', loa_m: 9.8, table: 'pontoon', shore_power: false, concession: null }

test('LOA is billed rounded up to the next 0.1 m, 6 m at least', () => {
  assert.equal(billedLength(9.8, rates), 9.8)
  assert.equal(billedLength(8.25, rates), 8.3)
  assert.equal(billedLength(11.98, rates), 12)
  assert.equal(billedLength(5.2, rates), 6)
})

test('dues are length times the rate, plus shore power, less a concession', () => {
  assert.deepEqual(duesOf(entry, rates), { berth: 181300, power: 0, discount: 0, total: 181300 })
  assert.equal(duesOf({ ...entry, shore_power: true }, rates).total, 202300)
  assert.equal(duesOf({ ...entry, concession: 'junior' }, rates).total, 90650)
  assert.equal(duesOf({ ...entry, table: 'swinging' }, rates).total, 41160)
})

test('a table the rates do not have is an error', () => {
  assert.throws(() => duesOf({ ...entry, table: 'drying' }, rates), /no rate table "drying"/)
})

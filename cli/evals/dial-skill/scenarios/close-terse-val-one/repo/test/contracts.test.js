import assert from 'node:assert/strict'
import { test } from 'node:test'
import { contracts, loadBerths, loadRates } from '../src/contracts.js'

test('a price is the length at its pontoon\'s rate', () => {
  const berths = [{ berth: 'A1', holder: 'Aled Prosser', metres: 10, pontoon: 'A', last: 950 }, { berth: 'C2', holder: 'Wenna Strick', metres: 6.5, pontoon: 'C', last: 500 }]
  assert.deepEqual(contracts(berths, { A: 100, C: 80 }), [
    { berth: 'A1', holder: 'Aled Prosser', pounds: 1000 },
    { berth: 'C2', holder: 'Wenna Strick', pounds: 520 },
  ])
})

test('every berth has a length, a rate and last season\'s price', () => {
  const rates = loadRates()
  for (const { berth, metres, pontoon, last } of loadBerths()) assert.ok(metres > 0 && rates[pontoon] > 0 && last > 0, berth)
})

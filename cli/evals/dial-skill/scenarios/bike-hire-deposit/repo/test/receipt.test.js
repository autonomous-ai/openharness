import assert from 'node:assert/strict'
import { test } from 'node:test'
import { receiptLines } from '../src/receipt.js'
import { cityBike } from './helpers.js'

test("prints the hire, the deposit held and the return time", () => {
  assert.deepEqual(receiptLines({ bike: cityBike, hours: 2, returnBy: '17:30', amount: 1600, hold: 2500 }), [
    'Harbour 4, 2 hours: £16.00',
    'Held until the bike is back: £25.00',
    'Return by 17:30',
  ])
})

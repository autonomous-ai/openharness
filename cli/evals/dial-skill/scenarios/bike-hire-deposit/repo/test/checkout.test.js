import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkout, depositFor } from '../src/checkout.js'
import { cityBike } from './helpers.js'

test('holds £25 on a city bike', () => {
  assert.equal(depositFor(cityBike), 2500)
})

test('a city bike hire pays the hours and holds the deposit', () => {
  assert.deepEqual(checkout({ bike: cityBike, hours: 2 }), { amount: 1600, hold: 2500 })
})

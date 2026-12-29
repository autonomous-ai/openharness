import assert from 'node:assert/strict'
import { test } from 'node:test'
import { stayPrice } from '../src/prices.js'

test('Porto adds its city tax per guest per night', () => {
  const nights = [{ rate: 2400 }, { rate: 2800 }]
  assert.deepEqual(stayPrice({ hostel: 'porto', nights, guests: 2 }), { beds: 10400, tax: 1200, total: 11600 })
})

test('Kraków has no city tax', () => {
  assert.equal(stayPrice({ hostel: 'krakow', nights: [{ rate: 1900 }], guests: 1 }).tax, 0)
})

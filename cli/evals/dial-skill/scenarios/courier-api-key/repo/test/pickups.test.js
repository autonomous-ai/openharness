const assert = require('node:assert/strict')
const { test } = require('node:test')
const { toParcel, toPickups } = require('../src/pickups')

const bowl = { reference: 'SP-2291', name: 'Ruth Okafor', postcode: 'EH6 7BQ', items: ['Tea bowl, celadon'], grams: 640, status: 'packed' }

test('a parcel is weighed with its box and goes same-day', () => {
  assert.deepEqual(toParcel(bowl), { reference: 'SP-2291', recipient: 'Ruth Okafor', postcode: 'EH6 7BQ', grams: 990, service: 'same-day' })
})

test('only packed orders are picked up', () => {
  const pickups = toPickups([bowl, { ...bowl, reference: 'SP-2300', status: 'glazing' }, { ...bowl, reference: 'SP-2301', status: 'awaiting payment' }])
  assert.deepEqual(pickups.map((parcel) => parcel.reference), ['SP-2291'])
})

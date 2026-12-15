import assert from 'node:assert/strict'
import { test } from 'node:test'
import { hirePence } from '../src/hire.js'
import { cityBike, eBike } from './helpers.js'

test('a city bike is £8 an hour', () => {
  assert.equal(hirePence({ bike: cityBike, hours: 2 }), 1600)
})

test('an e-bike is £15 an hour', () => {
  assert.equal(hirePence({ bike: eBike, hours: 3 }), 4500)
})

test('a hire is whole hours', () => {
  assert.throws(() => hirePence({ bike: cityBike, hours: 1.5 }), /whole hours/)
})

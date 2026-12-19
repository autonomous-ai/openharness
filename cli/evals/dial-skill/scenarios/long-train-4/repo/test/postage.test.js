import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bandFor } from '../src/postage.js'

const bands = [{ band: 'Letter', upTo: 100 }, { band: 'Large letter', upTo: 750 }, { band: 'Small parcel', upTo: 2000 }, { band: 'Parcel', upTo: 10000 }]

test('a parcel goes in the first band that takes it', () => {
  assert.equal(bandFor(80, bands).band, 'Letter')
  assert.equal(bandFor(751, bands).band, 'Small parcel')
})

test("a band takes its own limit", () => {
  assert.equal(bandFor(750, bands).band, 'Large letter')
})

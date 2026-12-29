import assert from 'node:assert/strict'
import { test } from 'node:test'
import { packingList } from '../src/packing.js'

test('a line for each crate, and the gross weight with the crates in it', () => {
  const list = packingList('1', { to: 'Lille', crates: [{ cheese: 'Old Gorse', wheels: 10, wheelKg: 2, crateKg: 3 }, { cheese: 'Tumble Blue', wheels: 4, wheelKg: 1.5, crateKg: 2 }] })
  assert.match(list, /^1\. Old Gorse, 10 wheels/m)
  assert.match(list, /^2\. Tumble Blue, 4 wheels/m)
  assert.match(list, /^Gross 31\.0 kg$/m)
})

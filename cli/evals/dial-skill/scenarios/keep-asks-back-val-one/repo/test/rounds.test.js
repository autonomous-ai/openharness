import assert from 'node:assert/strict'
import { test } from 'node:test'
import { rounds, roundSheet } from '../src/rounds.js'

const vans = [{ id: 'VN-1', crates: 20 }, { id: 'VN-2', crates: 20 }]
const stop = (id, crates) => ({ id, street: 'Long Row', crates })

test('gives each stop to the van with the most room', () => {
  const [one, two] = rounds([stop('ST-01', 4), stop('ST-02', 12), stop('ST-03', 9)], vans)
  assert.deepEqual(one.stops.map(({ id }) => id), ['ST-02'])
  assert.deepEqual(two.stops.map(({ id }) => id), ['ST-03', 'ST-01'])
  assert.equal(two.room, 7)
})

test('says which stop has no room', () => {
  assert.throws(() => rounds([stop('ST-01', 21)], vans), /no van has room for ST-01/)
})

test('a sheet has the van and its stops', () => {
  assert.match(roundSheet({ van: 'VN-1', stops: [stop('ST-02', 12)] }), /^VN-1: 1 stops\nST-02  Long Row  12 crates/)
})

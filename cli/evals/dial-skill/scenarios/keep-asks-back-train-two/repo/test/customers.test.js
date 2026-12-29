import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { onCabinet, speedLine } from '../src/customers.js'

const read = (file) => JSON.parse(readFileSync(file, 'utf8'))

test('finds the customers on a cabinet by the cabinet, not the street', () => {
  const customers = [{ ref: 'UF-1', address: '1 Mill Lane', cabinet: 4 }, { ref: 'UF-2', address: '41 Mill Lane', cabinet: 5 }]
  assert.deepEqual(onCabinet(customers, 4), ['UF-1'])
})

test('shows the last speed test', () => {
  assert.equal(speedLine({ ref: 'UF-1', name: 'Priya Nair', mbps: [212, 218.4] }), 'UF-1  Priya Nair: 218 Mbps')
})

test('every customer is on a cabinet we have, and each cabinet has one number', () => {
  const numbers = read('data/cabinets.json').map(({ number }) => number)
  assert.equal(new Set(numbers).size, numbers.length)
  for (const { ref, cabinet } of read('data/customers.json')) assert.ok(numbers.includes(cabinet), ref)
})

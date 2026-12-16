import assert from 'node:assert/strict'
import { test } from 'node:test'
import { receipt } from '../src/receipt.js'

const course = { id: 'SAT-HAND', name: 'Saturday handbuilding', weeks: 4, price: 180 }

test('greets the customer by first name and confirms the order and amount', () => {
  const text = receipt({ order: 'GH-3305', customer: 'Lowenna Spargo' }, course)
  assert.match(text, /^Hello Lowenna,/)
  assert.match(text, /Order GH-3305, £180\.00 paid/)
  assert.match(text, /Workshop, 4 weeks/)
})

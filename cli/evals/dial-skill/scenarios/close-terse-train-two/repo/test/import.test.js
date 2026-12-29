import assert from 'node:assert/strict'
import { test } from 'node:test'
import { customerFor, parseBookings } from '../src/import.js'

const customers = [{ id: 'C-1', name: 'Glen Esk Scouts' }, { id: 'C-2', name: 'Torrin Walking Club' }]

test('reads the bookings', () => {
  assert.deepEqual(parseBookings('customer,course,people\nGlen Esk Scouts,winter-skills,12\n'), [{ customer: 'Glen Esk Scouts', course: 'winter-skills', people: 12 }])
})

test('finds a customer we have', () => {
  assert.equal(customerFor('Torrin Walking Club', customers).id, 'C-2')
})

test('a name we do not have is new', () => {
  assert.equal(customerFor('Feshie Paddlers', customers), undefined)
})

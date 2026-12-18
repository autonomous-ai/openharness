import assert from 'node:assert/strict'
import { test } from 'node:test'
import { conditionReport } from '../src/condition.js'
import { crateList } from '../src/crates.js'
import { loanNumbers, readLoan } from '../src/loans.js'

test('every object of a loan is in a crate', () => {
  for (const loan of loanNumbers()) {
    const { objects, crates } = readLoan(loan)
    assert.deepEqual(crates.map((crate) => crate.holds).sort(), objects.map((object) => object.name).sort())
  }
})

test('the crate list has a line a crate', () => {
  const lines = crateList(readLoan('109')).split('\n')
  assert.equal(lines.length, 2)
  assert.match(lines[0], /^crate 1 .* Brass astrolabe$/)
})

test('the condition report names an object and its condition', () => {
  assert.equal(conditionReport({ objects: [{ name: 'Bronze hare', condition: 'sound' }] }), 'Bronze hare: sound')
})

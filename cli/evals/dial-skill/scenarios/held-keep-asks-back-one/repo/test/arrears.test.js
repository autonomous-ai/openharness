import assert from 'node:assert/strict'
import { test } from 'node:test'
import { arrears } from '../src/arrears.js'

test('what is owed is the rent of the months owed, the most first', () => {
  const list = arrears([
    { unit: 1, tenant: 'A', rent: 80, monthsOwed: 1, partPaid: 0 },
    { unit: 2, tenant: 'B', rent: 90, monthsOwed: 2, partPaid: 0 },
    { unit: 3, tenant: 'C', rent: 90, monthsOwed: 0, partPaid: 0 },
  ])
  assert.deepEqual(list.map(({ unit, owed }) => [unit, owed]), [[2, 180], [1, 80]])
})

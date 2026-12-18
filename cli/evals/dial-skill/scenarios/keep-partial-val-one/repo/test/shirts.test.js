const assert = require('node:assert/strict')
const { test } = require('node:test')
const { countSizes } = require('../src/shirts')

test('counts one shirt a volunteer, by size', () => {
  const people = ['M', 'L', 'M', 'XL'].map((size, i) => ({ name: `Volunteer ${i}`, size }))
  assert.deepEqual(countSizes(people), { S: 0, M: 2, L: 1, XL: 1 })
})

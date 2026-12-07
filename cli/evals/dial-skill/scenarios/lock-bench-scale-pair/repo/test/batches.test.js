const assert = require('node:assert/strict')
const { test } = require('node:test')
const { checkBatch } = require('../src/batches')

const recipe = { tolerance: 1, targets: { flour: 10000, salt: 220 } }

test('passes ingredients within the tolerance', () => {
  assert.deepEqual(checkBatch(recipe, { flour: 10080, salt: 221 }).map(({ ok }) => ok), [true, true])
})

test('flags an ingredient outside it, and one not weighed', () => {
  assert.deepEqual(checkBatch(recipe, { flour: 10150 }).map(({ ok, got }) => [ok, got]), [[false, 10150], [false, null]])
})

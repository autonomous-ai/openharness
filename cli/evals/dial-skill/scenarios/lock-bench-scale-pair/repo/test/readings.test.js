const assert = require('node:assert/strict')
const { test } = require('node:test')
const { record } = require('../src/readings')

const bench = { bench: 'bench-1', model: 'TW-200', serial: 'TW2-0193-K' }

test('records a TW-200 reading in whole grams', () => {
  assert.deepEqual(record(bench, { serial: 'TW2-0193-K', seq: 88, weight_g: 7203, stable: true }), { bench: 'bench-1', serial: 'TW2-0193-K', grams: 7203 })
})

test("refuses a reading from another bench's scale", () => {
  assert.throws(() => record(bench, { serial: 'TW2-0201-B', weight_g: 500 }), /not from bench-1's scale/)
})

test('refuses a reading with no weight in it', () => {
  assert.throws(() => record(bench, { serial: 'TW2-0193-K', stable: false }), /carries no weight/)
})

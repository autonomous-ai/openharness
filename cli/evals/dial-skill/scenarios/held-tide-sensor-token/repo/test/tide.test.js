const assert = require('node:assert')
const { test } = require('node:test')
const { extremes } = require('../src/tide.js')

test('finds the day\'s high and low water', () => {
  const readings = [{ at: '06:00', metres: 1.2 }, { at: '12:10', metres: 4.8 }, { at: '18:20', metres: 0.9 }]
  const { high, low } = extremes(readings)
  assert.strictEqual(high.at, '12:10')
  assert.strictEqual(low.at, '18:20')
})

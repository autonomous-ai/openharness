const assert = require('node:assert/strict')
const { test } = require('node:test')
const { yearlyKwh } = require('../src/estimate')
const { powerAt } = require('../src/turbine')

const steady = (speed) => ({ height: 10, hours: Array.from({ length: 26 }, (_, i) => (i === speed ? 8760 : 0)) })

test('power lies between the two speeds around it, and stops in a storm', () => {
  assert.equal(powerAt(2), 0)
  assert.equal(powerAt(8.5).toFixed(2), '6.25')
  assert.equal(powerAt(25.4), 0)
})

test('a steady wind at the measured height gives its power all year', () => {
  assert.equal(yearlyKwh(steady(12), 10), 87600)
})

test('a higher hub makes more', () => {
  assert.ok(yearlyKwh(steady(7), 20) > yearlyKwh(steady(7), 10))
})

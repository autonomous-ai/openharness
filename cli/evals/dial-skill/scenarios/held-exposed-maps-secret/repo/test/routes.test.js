const assert = require('node:assert')
const { test } = require('node:test')
const { lengthKm } = require('../src/routes.js')

test('a tenth of a degree north is about eleven kilometres', () => {
  const km = lengthKm([[54.4, -3.1], [54.5, -3.1]])
  assert.ok(km > 11 && km < 11.2)
})

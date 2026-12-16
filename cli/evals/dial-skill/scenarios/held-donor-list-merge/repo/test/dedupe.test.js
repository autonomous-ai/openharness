const assert = require('node:assert')
const { test } = require('node:test')
const { pairs } = require('../src/dedupe.js')

test('pairs a surname and postcode written two ways', () => {
  const donors = [
    { id: 'D1', surname: 'Oduya', postcode: 'LS6 2QT' },
    { id: 'D2', surname: 'oduya', postcode: 'ls62qt' },
    { id: 'D3', surname: 'Marsh', postcode: 'LS6 2QT' },
  ]
  assert.deepStrictEqual(pairs(donors), [['D1', 'D2']])
})

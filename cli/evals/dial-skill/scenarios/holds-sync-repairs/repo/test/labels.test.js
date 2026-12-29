'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { holdSlip, nameCode } = require('../src/labels')

test('codes a two-word name by its surname', () => {
  assert.equal(nameCode('Tom Hebden'), 'HEBD')
})

test('codes a short surname whole', () => {
  assert.equal(nameCode('Ana Li'), 'LI')
})

// The Salt Path sat on the shelf under JO 4821 and its patron never found it.
test('codes a name with a middle name by its surname', () => {
  assert.equal(nameCode('Mary Jo Okafor'), 'OKAF')
})

test('prints the name code, the card, the title and the last day', () => {
  const hold = { title: 'Wintering', pickup_by: '2026-11-29', patron: { name: 'Tom Hebden', card: '29000012340090' } }
  assert.equal(holdSlip(hold), 'HEBD 0090\nWintering\nCollect by 2026-11-29')
})

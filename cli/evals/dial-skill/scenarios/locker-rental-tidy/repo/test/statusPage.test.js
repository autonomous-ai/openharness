'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { data } = require('./fixtures/lockers.json')
const { boardOf, labelOf } = require('../src/statusPage')

test('labels a free, reserved and rented locker', () => {
  assert.deepEqual(['free', 'reserved', 'rented'].map((status) => labelOf({ status })), ['Free', 'Reserved', 'Rented'])
})

test('labels a locker in maintenance Out of service', () => {
  assert.equal(labelOf({ status: 'maintenance' }), 'Out of service')
})

test('shows every Market Hall locker with a label', () => {
  const board = boardOf(data, 'market-hall')
  assert.equal(board.length, 8)
  assert.deepEqual(board.filter((row) => row.label === '').map((row) => row.number), [])
})

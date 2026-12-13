'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { buildSheet } = require('../src/bakeSheet')
// Saturday 5 December's export, the morning the bakers made one lemon drizzle too few.
const { data: orders } = require('./fixtures/orders-2026-12-05.json')

test('counts every cake ordered', () => {
  const { cakes } = buildSheet(orders)
  const want = { 'Lemon drizzle loaf': 4, 'Victoria sponge, 8 inch': 1, 'Chocolate fudge cake, 8 inch': 1, 'Carrot cake, 6 inch': 2 }
  for (const [name, count] of Object.entries(want)) {
    const got = cakes.find((cake) => cake.name === name)?.count ?? 0
    assert.equal(got, count, `${name}: the sheet says ${got}, the orders say ${count}`)
  }
})

test('leaves cancelled orders off the sheet', () => {
  const { orders: listed } = buildSheet(orders)
  assert.ok(!listed.some((order) => order.id === 'OK-10240'), 'OK-10240 was cancelled but is on the sheet')
})

test('marks a same-day order placed after the cutoff as late', () => {
  const late = buildSheet(orders).orders.filter((order) => order.late).map((order) => order.id)
  assert.deepEqual(late, ['OK-10247'])
})

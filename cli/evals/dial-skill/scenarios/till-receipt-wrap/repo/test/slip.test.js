'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { columns } = require('../src/paper')
const { formatSlip } = require('../src/slip')
const { data: orders } = require('./fixtures/tenderhob/orders.json')

const money = (pence) => (pence / 100).toFixed(2)

test('every line fits the paper', () => {
  const width = columns()
  for (const order of orders) {
    for (const line of formatSlip(order).split('\n')) {
      assert.ok(line.length <= width, `line wider than ${width} characters: "${line}"`)
    }
  }
})

test('prices end at the right edge', () => {
  const width = columns()
  for (const order of orders) {
    const lines = formatSlip(order).split('\n')
    for (const item of order.items) {
      const price = money(item.qty * item.unit_price)
      assert.ok(lines.some((line) => line.length === width && line.endsWith(price)), `#${order.number}: no line ends in ${price} at the edge`)
    }
    assert.ok(lines.some((line) => line.startsWith('TOTAL') && line.length === width && line.endsWith(money(order.total))))
  }
})

test('names the customer and the time to collect', () => {
  assert.match(formatSlip(orders[0]), /Priya, ready 12:30/)
})

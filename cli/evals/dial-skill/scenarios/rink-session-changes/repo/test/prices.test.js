const assert = require('node:assert/strict')
const { test } = require('node:test')
const { formatPrice, priceList } = require('../src/prices')
const { readPrices } = require('../src/sessions')

test('prices print in pounds and pence', () => {
  assert.equal(formatPrice(750), '£7.50')
  assert.equal(formatPrice(2200), '£22.00')
})

test('the price board lists every band and skate hire', () => {
  const lines = priceList(readPrices())
  for (const band of ['Public skate', 'Parent and toddler', 'Disco skate']) assert.ok(lines.includes(band), band)
  assert.match(lines.at(-1), /^Skate hire +£2\.50$/)
})

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { pounds, shopPage } = require('../src/shop')

const title = { sku: 'IL-90', title: 'Low Water', author: 'Wenna Trist', form: 'poetry', pages: 60, price: 950, copies: 3 }

test('a price is in pounds and pence', () => {
  assert.equal(pounds(950), '£9.50')
  assert.equal(pounds(1300), '£13.00')
})

test('a title on the shelf has a row with its author, its price and In stock', () => {
  assert.match(shopPage([title]), /<i>Low Water<\/i><\/td><td>Wenna Trist<\/td><td>poetry<\/td><td>£9\.50<\/td><td>In stock<\/td>/)
})

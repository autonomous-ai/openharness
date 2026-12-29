const assert = require('node:assert/strict')
const { test } = require('node:test')
const { label } = require('../src/label')
const { stockList } = require('../src/stock')

const oat = { id: 'oat', name: 'Oat flour', grams: 500, grain: 'Oats', organic: false }

test('a label has its grain in capitals and its weight in kilos', () => {
  assert.equal(label(oat), 'THISTLEQUERN MILL\nOat flour\nIngredients: OATS\n0.5 kg')
})

test('an organic flour has the organic line under its name', () => {
  assert.equal(label({ ...oat, organic: true }).split('\n')[2], 'Organic, licence TQM 118')
})

test('the stock list gives the kilos of each flour', () => {
  assert.match(stockList([oat], { oat: 75 }), /^Oat flour\s+75 kg/)
})

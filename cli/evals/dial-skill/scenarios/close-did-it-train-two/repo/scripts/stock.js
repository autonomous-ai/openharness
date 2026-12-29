const stock = require('../data/stock.json')
const { stockList } = require('../src/stock')
const { flours } = require('./flours')

console.log(stockList(flours, stock))

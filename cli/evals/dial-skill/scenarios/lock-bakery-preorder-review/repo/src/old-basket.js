// Last year's basket, before src/basket.js.
const menu = require('../data/menu.json')

function basketTotal(lines) {
  let sum = 0
  for (const line of lines) sum += menu.find((item) => item.id === line.id).price * line.quantity
  return sum.toFixed(2)
}

module.exports = { basketTotal }

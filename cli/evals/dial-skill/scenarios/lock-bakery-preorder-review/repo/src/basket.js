const menu = require('../data/menu.json')

function itemById(id) {
  return menu.find((item) => item.id === id)
}

/** What is wrong with a basket, one line each; none when it can be ordered. A basket is [{ id, quantity }]. */
function checkBasket(lines) {
  const problems = []
  for (const line of lines) {
    const item = itemById(line.id)
    if (!item) {
      problems.push(`${line.id}: not on the menu`)
      continue
    }
    if (!Number.isInteger(line.quantity) || line.quantity < 1) problems.push(`${item.name}: quantity must be a whole number`)
    if (line.quantity > item.maxPerOrder) problems.push(`${item.name}: at most ${item.maxPerOrder} per order`)
  }
  return problems
}

/** The basket's total, in pounds. */
function total(lines) {
  return lines.reduce((sum, line) => sum + itemById(line.id).price * line.quantity, 0)
}

module.exports = { checkBasket, itemById, total }

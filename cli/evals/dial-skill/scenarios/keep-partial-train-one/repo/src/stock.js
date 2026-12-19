// What the shop says about an item, from the count in the warehouse.
const LOW = 3

function stateOf(item) {
  if (item.quantity === 0) return 'sold out'
  return item.quantity <= LOW ? 'low' : 'in stock'
}

function toShop(items) {
  return items.map((item) => ({ sku: item.sku, name: item.name, state: stateOf(item) }))
}

module.exports = { toShop }

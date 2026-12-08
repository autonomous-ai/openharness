'use strict'

const { isLate } = require('./cutoff')

/** The bakers' sheet for a day's orders: how many of each cake, and the orders by collection time. */
function buildSheet(orders) {
  const cakes = new Map()
  for (const order of orders) {
    for (const item of order.items) cakes.set(item.name, (cakes.get(item.name) ?? 0) + 1)
  }
  const list = [...orders].sort((a, b) => a.collect_at.localeCompare(b.collect_at)).map((order) => ({
    id: order.id,
    collectAt: order.collect_at,
    customer: order.customer,
    items: order.items,
    late: isLate(order),
  }))
  return { cakes: [...cakes].map(([name, count]) => ({ name, count })), orders: list }
}

module.exports = { buildSheet }

'use strict'

const { daysUntil, parseBestBefore } = require('./dates')

const USE_FIRST_DAYS = 14

/** Everything with a best-before date within the next 14 days, soonest first. */
function useFirst(items, now = new Date()) {
  return items
    .map((item) => ({ item, date: parseBestBefore(item.best_before) }))
    .filter(({ date }) => date !== null)
    .map(({ item, date }) => ({ sku: item.sku, name: item.name, onHand: item.on_hand, bestBefore: date, days: daysUntil(date, now) }))
    .filter(({ days }) => days <= USE_FIRST_DAYS)
    .sort((a, b) => a.days - b.days || a.name.localeCompare(b.name))
}

/** What to ask donors for: the items running low, the emptiest shelves first. */
function lowStock(items) {
  return items
    .filter((item) => item.reorder_level > 0 && item.on_hand < item.reorder_level)
    .map((item) => ({ sku: item.sku, name: item.name, onHand: item.on_hand, reorderLevel: item.reorder_level, unit: item.unit }))
    .sort((a, b) => a.onHand / a.reorderLevel - b.onHand / b.reorderLevel || a.name.localeCompare(b.name))
}

module.exports = { useFirst, lowStock, USE_FIRST_DAYS }

// One row of analytics.orders_daily per order; cancelled orders never reach the dashboards.
function toRow(order) {
  return {
    order_id: order.id,
    placed_at: order.placedAt,
    country: order.shipping.country,
    items: order.lines.reduce((sum, line) => sum + line.quantity, 0),
    total_cents: order.lines.reduce((sum, line) => sum + line.quantity * line.unitCents, 0),
    currency: order.currency,
  }
}

function toRows(orders) {
  return orders.filter((order) => order.status !== 'cancelled').map(toRow)
}

function toNdjson(rows) {
  return rows.map((row) => JSON.stringify(row)).join('\n') + '\n'
}

module.exports = { toRow, toRows, toNdjson }

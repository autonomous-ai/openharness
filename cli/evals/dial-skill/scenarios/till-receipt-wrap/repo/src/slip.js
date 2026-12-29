'use strict'

// The width of a line on the 80 mm rolls the printer came with.
const WIDTH = 48

const money = (pence) => (pence / 100).toFixed(2)
const center = (text) => ' '.repeat(Math.max(0, Math.floor((WIDTH - text.length) / 2))) + text
const row = (left, right) => left + ' '.repeat(Math.max(1, WIDTH - left.length - right.length)) + right

/** An order's collection slip, as lines of plain text for the counter printer. */
function formatSlip(order) {
  const lines = [
    center('CRUMB QUAY CAFE'),
    center(`Collection #${order.number}`),
    `${order.customer.first_name}, ready ${order.pickup_at.slice(11, 16)}`,
    '-'.repeat(WIDTH),
    ...order.items.map((item) => row(`${item.qty} x ${item.name}`, money(item.qty * item.unit_price))),
    '-'.repeat(WIDTH),
    row('TOTAL', money(order.total)),
  ]
  if (order.note) lines.push(`Note: ${order.note}`)
  return lines.join('\n')
}

module.exports = { formatSlip }

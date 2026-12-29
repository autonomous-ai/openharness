import { SESSION_PENCE } from './fees.js'

// A booking's lines on the member's monthly invoice. A cancelled booking has none.
export function invoiceLines(booking) {
  if (booking.cancelled) return []
  return [{ label: `Lane ${booking.lane}, one hour`, pence: SESSION_PENCE }]
}

export function invoiceTotal(lines) {
  return lines.reduce((sum, line) => sum + line.pence, 0)
}

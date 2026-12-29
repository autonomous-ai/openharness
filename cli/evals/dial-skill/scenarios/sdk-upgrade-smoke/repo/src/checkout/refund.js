import { qm } from '../lib/analytics.js'

const REASONS = ['wrong-edition', 'duplicate', 'file-unreadable', 'other']
/** Refunds after this many days go to support, who look at the download log first. */
const WINDOW_DAYS = 30

export function refundOrder(order, { reason, paidAt, now = new Date() }) {
  if (!REASONS.includes(reason)) throw new Error(`unknown refund reason: ${reason}`)
  const days = (now.getTime() - new Date(paidAt).getTime()) / 86_400_000
  if (days > WINDOW_DAYS) throw new Error(`order ${order.id} is past the ${WINDOW_DAYS}-day refund window`)
  qm.track('Order Refunded', { userId: order.userId, orderId: order.id, amountCents: order.totalCents, reason })
  return { orderId: order.id, amountCents: order.totalCents, reason }
}

import { qm } from '../lib/analytics.js'

const FILES = process.env.FILES_BASE_URL ?? 'https://files.fernquarto.io'

/** The PDF link for a score the order paid for; anything else is refused. */
export function deliverDownload(order, scoreId) {
  if (!order.items.some((item) => item.scoreId === scoreId)) throw new Error(`order ${order.id} does not include ${scoreId}`)
  qm.track('Score Downloaded', { userId: order.userId, orderId: order.id, scoreId })
  return `${FILES}/scores/${encodeURIComponent(scoreId)}.pdf?order=${encodeURIComponent(order.id)}`
}

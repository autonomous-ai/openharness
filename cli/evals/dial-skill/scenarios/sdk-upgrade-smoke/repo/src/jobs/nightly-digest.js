import { qm } from '../lib/analytics.js'

/** The day's sales for the morning digest. It runs last each night, so it sends what the day left in the queue too. */
export async function sendDigest(orders, day) {
  const today = orders.filter((order) => order.paidAt.startsWith(day))
  const revenueCents = today.reduce((sum, order) => sum + order.totalCents, 0)
  qm.track('Daily Sales Digest', { day, orders: today.length, revenueCents })
  await qm.flush()
  return { day, orders: today.length, revenueCents }
}

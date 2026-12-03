import { randomUUID } from 'node:crypto'
import { qm } from '../lib/analytics.js'

/** The paid order for a cart; a coupon takes a whole percentage off the total, rounded down to the cent. */
export function completeOrder(cart, userId, { couponPercent = 0 } = {}) {
  if (cart.items.length === 0) throw new Error('the cart is empty')
  if (!Number.isInteger(couponPercent) || couponPercent < 0 || couponPercent > 100) throw new Error(`coupon out of range: ${couponPercent}`)
  const subtotal = cart.items.reduce((sum, item) => sum + item.priceCents, 0)
  const totalCents = subtotal - Math.floor((subtotal * couponPercent) / 100)
  const order = { id: `ord_${randomUUID().slice(0, 8)}`, userId, items: cart.items, totalCents }
  qm.track('Order Completed', { userId, orderId: order.id, totalCents, items: order.items.length })
  return order
}

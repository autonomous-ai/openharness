import { qm } from '../lib/analytics.js'

/** A digital score is bought once: adding one already in the cart leaves the cart as it is. */
export function addToCart(cart, score, userId) {
  if (cart.items.some((item) => item.scoreId === score.id)) return cart
  qm.track('Item Added', { userId, scoreId: score.id, priceCents: score.priceCents })
  return { ...cart, items: [...cart.items, { scoreId: score.id, title: score.title, priceCents: score.priceCents }] }
}

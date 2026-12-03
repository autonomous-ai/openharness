import { product } from './catalog.js'

// Shipping by the parcel's weight; free from FREE_FROM_CENTS of flour.
const SHIPPING = [
  { upToGrams: 2000, cents: 390 },
  { upToGrams: 10000, cents: 690 },
  { upToGrams: 32000, cents: 1290 },
]
export const FREE_FROM_CENTS = 6000

export function createCart() {
  return { lines: [] }
}

export function addItem(cart, sku, quantity = 1) {
  if (!Number.isInteger(quantity) || quantity < 1) throw new Error('quantity must be a whole number, 1 or more')
  product(sku)
  const line = cart.lines.find((one) => one.sku === sku)
  if (line) line.quantity += quantity
  else cart.lines.push({ sku, quantity })
  return cart
}

export function totals(cart) {
  const items = cart.lines.reduce((sum, { sku, quantity }) => sum + product(sku).cents * quantity, 0)
  const grams = cart.lines.reduce((sum, { sku, quantity }) => sum + product(sku).grams * quantity, 0)
  const shipping = shippingFor(items, grams)
  return { items, shipping, total: items + shipping }
}

function shippingFor(items, grams) {
  const band = SHIPPING.find(({ upToGrams }) => grams <= upToGrams)
  if (!band) throw new Error('parcel over 32 kg: split the order')
  return items === 0 || items >= FREE_FROM_CENTS ? 0 : band.cents
}

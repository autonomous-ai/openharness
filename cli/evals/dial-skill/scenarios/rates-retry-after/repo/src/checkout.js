// Sales tax for a cart at checkout, from the shipping address's Marshtax rate.

export function subtotalCents(items) {
  return items.reduce((sum, { unitCents, quantity }) => sum + unitCents * quantity, 0)
}

export async function quoteTax({ items, address }, rates) {
  const subtotal = subtotalCents(items)
  const rate = await rates.lookupRate({ postalCode: address.postalCode, country: address.country })
  // Marshtax rates are fractions (0.08625), and we charge whole cents, rounded half up.
  const taxCents = Math.round(subtotal * rate.combinedRate)
  return { subtotalCents: subtotal, taxCents, totalCents: subtotal + taxCents, rate: rate.combinedRate }
}

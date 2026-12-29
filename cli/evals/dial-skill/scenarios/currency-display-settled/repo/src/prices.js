const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })

// A price in whole US cents, as shoppers read it: $1,299.00.
export function formatPrice(cents) {
  return usd.format(cents / 100)
}

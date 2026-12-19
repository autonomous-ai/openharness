// What a course costs a family, in whole pounds.
export function familyPrice(prices, level, children) {
  const full = prices[level]
  if (children === 1) return full
  return Math.round(children * full * (1 - prices.siblingOff / 100))
}

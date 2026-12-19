// What a booking pays, in pounds.
export function ticketPrice(prices, adults, children) {
  return adults * prices.adult + children * prices.child
}

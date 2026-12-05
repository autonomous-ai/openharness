export function placeOrder(cart, orders) {
  const total = cart.lines.reduce((sum, line) => sum + line.unitCents * line.quantity, 0)
  // Pending until Settlewisp's payment.succeeded webhook arrives: the redirect back from the payment page proves nothing.
  return orders.create({ lines: cart.lines, totalCents: total, status: 'pending' })
}

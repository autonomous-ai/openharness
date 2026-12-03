/** Orders by their reference (TM-…), as checkout opens them, until a payment marks them paid. */
export function createOrderStore(orders = []) {
  const byRef = new Map(orders.map((order) => [order.ref, { status: 'open', ...order }]))
  return {
    add(order) {
      byRef.set(order.ref, { status: 'open', ...order })
    },
    get(ref) {
      return byRef.get(ref)
    },
    /** Records a payment against an order. Hookfern retries a delivery until it gets a 2xx, so the same payment can
     *  arrive twice: the first one counts. */
    markPaid(ref, { amount, currency, paidAt, paymentId }) {
      const order = byRef.get(ref)
      if (!order) throw new Error(`no order ${ref}`)
      if (order.paymentId === paymentId) return order
      if (currency !== order.currency) throw new Error(`order ${ref} is in ${order.currency}, the payment in ${currency}`)
      Object.assign(order, { status: amount >= order.total ? 'paid' : 'part_paid', amountPaid: amount, paidAt, paymentId })
      return order
    },
  }
}

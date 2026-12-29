/** Our orders by their reference (TF-…), each with its Rillstock id. */
export function createOrderStore(orders = []) {
  const byRef = new Map(orders.map((order) => [order.ref, { ...order }]))
  return {
    get(ref) {
      return byRef.get(ref)
    },
    update(ref, changes) {
      const order = byRef.get(ref)
      if (!order) throw new Error(`no order ${ref}`)
      return Object.assign(order, changes)
    },
  }
}

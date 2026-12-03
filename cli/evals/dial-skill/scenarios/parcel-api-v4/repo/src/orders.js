/** The shop's orders, kept in memory by the storefront and loaded from its database at start. An order's `shipment` is
 *  what src/shipping/shipment.js keeps of its Parcelbrae shipment. */
export function createOrderStore(list) {
  const orders = new Map(list.map((order) => [order.ref, order]))

  function get(ref) {
    const order = orders.get(ref)
    if (!order) throw new Error(`no order ${ref}`)
    return order
  }

  return {
    get,
    all: () => [...orders.values()],
    findByTracking: (trackingNo) => [...orders.values()].find((order) => order.shipment?.tracking_no === trackingNo) ?? null,
    update(ref, changes) {
      const order = { ...get(ref), ...changes }
      orders.set(ref, order)
      return order
    },
  }
}

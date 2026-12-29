/** Reads a shipment's latest status and delivery date from Parcelbrae onto its order. `delayed` when the date moved
 *  later, so the storefront sends the delay email. */
export async function refreshTracking({ orders, parcelbrae }, ref) {
  const order = orders.get(ref)
  const latest = await parcelbrae.getShipment(order.shipment.id)
  const delayed = order.shipment.eta !== null && latest.eta !== null && latest.eta > order.shipment.eta
  const shipment = { ...order.shipment, status: latest.status, eta: latest.eta }
  return { order: orders.update(ref, { shipment }), delayed }
}

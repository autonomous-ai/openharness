/** Parcelbrae's `shipment.updated` event (docs/parcelbrae-api.md, Webhooks), its signature already checked by the
 *  storefront: the order with that tracking number takes the shipment's status and date. */
export function handleShipmentEvent({ orders }, event) {
  if (event.type !== 'shipment.updated') return { handled: false }
  const shipment = event.data
  const order = orders.findByTracking(shipment.tracking_no)
  // A parcel sent from the Parcelbrae dashboard by hand has no order here.
  if (!order) return { handled: false }
  orders.update(order.ref, { shipment: { ...order.shipment, status: shipment.status, eta: shipment.eta } })
  return { handled: true, ref: order.ref }
}

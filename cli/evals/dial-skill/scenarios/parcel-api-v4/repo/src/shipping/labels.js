import { shipmentOf } from './shipment.js'

/** Buys a Parcelbrae label for a paid order and keeps its shipment on the order. */
export async function buyLabel({ orders, parcelbrae }, ref) {
  const order = orders.get(ref)
  if (order.status !== 'paid') throw new Error(`order ${ref} is ${order.status}, not paid`)
  const created = await parcelbrae.createShipment({
    reference: ref,
    service: 'standard',
    to: order.address,
    parcel: { weight_g: order.items.reduce((grams, item) => grams + item.weight_g * item.quantity, 0) },
  })
  return orders.update(ref, { status: 'label_bought', shipment: shipmentOf(created) })
}

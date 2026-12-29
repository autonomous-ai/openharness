import { deliveryDate, trackingUrl } from '../shipping/shipment.js'

/** The email a customer gets when Parcelbrae moves their delivery date later. */
export function delayedEmail(order) {
  const { shipment } = order
  return {
    subject: `Your Teasel Cove order ${order.ref} is running late`,
    text: [
      `Hello ${order.name},`,
      '',
      `Parcelbrae now expects to deliver your parcel on ${deliveryDate(shipment.eta)}. Sorry for the wait.`,
      `Tracking number ${shipment.tracking_no}: ${trackingUrl(shipment)}`,
      '',
      'Teasel Cove',
    ].join('\n'),
  }
}

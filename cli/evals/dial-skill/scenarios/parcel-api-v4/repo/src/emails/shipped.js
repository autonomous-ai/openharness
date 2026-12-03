import { deliveryDate, trackingUrl } from '../shipping/shipment.js'

/** The email a customer gets when their label is bought. */
export function shippedEmail(order) {
  const { shipment } = order
  const arrives = shipment.eta ? `It should arrive on ${deliveryDate(shipment.eta)}.` : 'We will send its delivery date once the carrier has it.'
  return {
    subject: `Your Teasel Cove order ${order.ref} is on its way`,
    text: [
      `Hello ${order.name},`,
      '',
      `Your tea is packed and with Parcelbrae. ${arrives}`,
      `Tracking number: ${shipment.tracking_no}`,
      `Follow it at ${trackingUrl(shipment)}`,
      '',
      'Teasel Cove',
    ].join('\n'),
  }
}

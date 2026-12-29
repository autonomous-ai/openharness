import { deliveryDate, trackingUrl } from '../shipping/shipment.js'

const STATUS = {
  label_created: 'Packed, waiting for the carrier',
  in_transit: 'On its way',
  out_for_delivery: 'Out for delivery today',
  delivered: 'Delivered',
  exception: 'The carrier has a problem with this parcel; we will be in touch',
}

const escape = (text) => String(text).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])

/** The parcel part of https://shop.teaselcove.io/orders/<ref>. */
export function orderStatusHtml(order) {
  const { shipment } = order
  if (!shipment) return '<section class="parcel"><p>We are packing your order.</p></section>'
  const lines = [`<p class="status">${escape(STATUS[shipment.status] ?? shipment.status)}</p>`]
  if (shipment.eta && shipment.status !== 'delivered') lines.push(`<p class="eta">Expected ${escape(deliveryDate(shipment.eta))}</p>`)
  lines.push(`<p><a href="${escape(trackingUrl(shipment))}">Track ${escape(shipment.tracking_no)}</a></p>`)
  return `<section class="parcel">${lines.join('')}</section>`
}

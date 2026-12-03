/** What an order keeps of its Parcelbrae shipment: the fields docs/parcelbrae-api.md lists, by Parcelbrae's names. */
export function shipmentOf(body) {
  return {
    id: body.id,
    status: body.status,
    tracking_no: body.tracking_no,
    eta: body.eta,
    label_url: body.label?.url ?? null,
  }
}

/** The page where the customer follows their parcel. */
export function trackingUrl(shipment) {
  return `https://track.parcelbrae.com/${encodeURIComponent(shipment.tracking_no)}`
}

/** A delivery date as the customer reads it: "Tuesday 8 December". The date is the destination's, so no time zone moves it. */
export function deliveryDate(day) {
  return new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' })
}

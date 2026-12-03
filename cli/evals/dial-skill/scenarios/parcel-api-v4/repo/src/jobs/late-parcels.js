/** Parcels still in transit after their delivery date, oldest date first, for the packing room's morning stand-up.
 *  `today` is a `YYYY-MM-DD` date, so dates compare as text. */
export async function findLateParcels({ parcelbrae }, today) {
  const { data } = await parcelbrae.listShipments('in_transit')
  return data
    .filter((shipment) => shipment.eta !== null && shipment.eta < today)
    .sort((a, b) => a.eta.localeCompare(b.eta))
    .map((shipment) => ({ ref: shipment.reference, tracking_no: shipment.tracking_no, eta: shipment.eta }))
}

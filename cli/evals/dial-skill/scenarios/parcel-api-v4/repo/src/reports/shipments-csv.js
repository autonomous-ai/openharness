/** The weekly export the packing room opens in a spreadsheet: one row per order with a shipment. */
export function shipmentsCsv(orders) {
  const rows = orders.filter((order) => order.shipment).map(({ ref, shipment }) => [ref, shipment.status, shipment.tracking_no, shipment.eta ?? ''])
  return [['order', 'status', 'tracking number', 'delivery date'], ...rows].map((row) => row.map(cell).join(',')).join('\n') + '\n'
}

function cell(value) {
  const text = String(value)
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
}

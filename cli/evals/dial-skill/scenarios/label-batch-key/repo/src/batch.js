/** A Gableship label batch (docs/gableship-labels.md): one shipment per order ready to ship, parcels in whole ounces. */
export function buildBatch(orders, { from, format, date = new Date() }) {
  const day = date.toISOString().slice(0, 10)
  return {
    reference: `ostlerhive-${day}`,
    label_format: format,
    ship_from: from,
    shipments: orders
      .filter((order) => order.status === 'ready')
      .map((order) => ({
        reference: order.id,
        service: order.express ? 'priority' : 'ground',
        ship_to: order.ship_to,
        // Gableship rates by the ounce and refuses fractions.
        parcel: { weight_oz: Math.ceil(order.items.reduce((sum, item) => sum + item.weight_oz * item.quantity, 0)) },
      })),
  }
}

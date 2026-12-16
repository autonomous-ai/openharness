// What Haulnettle's van collects: one parcel per packed order, weighed with its box.
const BOX_GRAMS = 350

function toParcel(order) {
  return {
    reference: order.reference,
    recipient: order.name,
    postcode: order.postcode,
    grams: order.grams + BOX_GRAMS,
    service: 'same-day',
  }
}

function toPickups(orders) {
  return orders.filter((order) => order.status === 'packed').map(toParcel)
}

module.exports = { toParcel, toPickups }

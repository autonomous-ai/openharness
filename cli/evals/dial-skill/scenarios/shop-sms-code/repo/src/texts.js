// The text a customer gets once their order is packed and on the collection shelf.
const SHOP = 'Button Thrift, 14 Wellgate'

function toText(order) {
  const first = order.name.split(' ')[0]
  return {
    to: order.phone.replace(/\s+/g, ''),
    text: `Hi ${first}, your order ${order.order} is ready to collect at ${SHOP}, Tue-Sat 10-4. We keep it for 14 days.`,
  }
}

function toTexts(orders) {
  return orders.filter((order) => order.status === 'packed').map(toText)
}

module.exports = { toText, toTexts }

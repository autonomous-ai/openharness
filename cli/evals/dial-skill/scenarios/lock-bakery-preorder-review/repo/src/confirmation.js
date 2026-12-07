const { itemById, total } = require('./basket')

function confirmationText(order) {
  return [
    `Thank you for your order ${order.id}.`,
    ...order.lines.map((line) => `${line.quantity} x ${itemById(line.id).name}`),
    `Total paid: £${total(order.lines)}`,
    `Collect it on ${order.collect.date} at ${order.collect.slot}, from the shop on Lemon Street.`,
  ].join('\n')
}

module.exports = { confirmationText }

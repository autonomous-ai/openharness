'use strict'

const imposition = require('../config/imposition.json')

/** How many press sheets an order needs, at `perSheet` items on a sheet. */
function sheetsFor(quantity, perSheet) {
  return Math.floor(quantity / perSheet)
}

/** The job ticket the press room works from. */
function ticketFor(order) {
  const layout = imposition[order.product]
  if (!layout) throw new Error(`order ${order.orderNo}: no imposition for ${order.product}`)
  return {
    orderNo: order.orderNo,
    customer: order.customer,
    product: order.product,
    quantity: order.quantity,
    stock: layout.stock,
    sheet: layout.sheet,
    perSheet: layout.per_sheet,
    sheets: sheetsFor(order.quantity, layout.per_sheet),
    due: order.due,
  }
}

module.exports = { sheetsFor, ticketFor }

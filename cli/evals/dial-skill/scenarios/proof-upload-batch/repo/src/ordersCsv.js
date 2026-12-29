'use strict'

const COLUMNS = ['order_no', 'customer', 'product', 'quantity', 'due']

/** The orders in a web shop export, one object a row, the quantity as a number. */
function parseOrdersCsv(text) {
  const lines = text.split(/\r?\n/).filter((line) => line.trim() !== '')
  const [header, ...rows] = lines
  const names = header.split(',')
  for (const column of COLUMNS) {
    if (!names.includes(column)) throw new Error(`the export has no ${column} column`)
  }
  return rows.map((line) => {
    const fields = line.split(',')
    const row = Object.fromEntries(names.map((name, i) => [name, (fields[i] ?? '').trim()]))
    return {
      orderNo: row.order_no,
      customer: row.customer,
      product: row.product,
      quantity: Number(row.quantity),
      due: row.due,
    }
  })
}

module.exports = { parseOrdersCsv }

'use strict'

const fs = require('node:fs')
const { parseOrdersCsv } = require('../src/ordersCsv')

const file = process.argv[2]
if (!file) {
  console.error('usage: npm run import -- <export.csv>')
  process.exit(2)
}
for (const order of parseOrdersCsv(fs.readFileSync(file, 'utf8'))) {
  console.log(`${order.orderNo}  ${order.customer.padEnd(28)} ${String(order.quantity).padStart(5)} × ${order.product.padEnd(16)} due ${order.due}`)
}

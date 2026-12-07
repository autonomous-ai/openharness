'use strict'

const fs = require('node:fs')
const { parseOrdersCsv } = require('../src/ordersCsv')
const { ticketFor } = require('../src/tickets')

const file = process.argv[2]
if (!file) {
  console.error('usage: npm run tickets -- <export.csv>')
  process.exit(2)
}
for (const order of parseOrdersCsv(fs.readFileSync(file, 'utf8'))) {
  const t = ticketFor(order)
  console.log(`JOB ${t.orderNo} · ${t.customer} · due ${t.due}`)
  console.log(`  ${t.quantity} ${t.product} on ${t.stock}, ${t.perSheet} up on ${t.sheet}: pull ${t.sheets} sheets`)
}

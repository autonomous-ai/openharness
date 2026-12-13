'use strict'

// Prints the bake sheet from the morning's export, for the bakers.
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const { buildSheet } = require('../src/bakeSheet')
const { sameDayCutoff } = require('../src/cutoff')

const file = process.argv[2] ?? join(__dirname, '..', 'exports', 'orders.json')
const { collect_on: day, data } = JSON.parse(readFileSync(file, 'utf8'))
const { cakes, orders } = buildSheet(data)

console.log(`ICING HOLT · BAKE SHEET · ${day} · same-day orders close at ${sameDayCutoff}`)
console.log('')
for (const { name, count } of cakes) console.log(`${name.padEnd(28)}${count}`)
console.log('')
for (const order of orders) {
  const items = order.items.map((i) => `${i.qty} × ${i.name}${i.inscription ? ` ("${i.inscription}")` : ''}`).join(', ')
  console.log(`${order.collectAt}  ${order.id}  ${order.customer.padEnd(14)}${items}${order.late ? '   LATE' : ''}`)
}

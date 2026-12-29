'use strict'

// Run on the shop PC at 6am (node --env-file=.env tools/pull-orders.js): saves today's orders from Orderkestle into
// exports/orders.json for npm run bake-sheet.
const { writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { ordersFor } = require('../src/orderkestle')

const day = process.argv[2] ?? new Date().toISOString().slice(0, 10)

ordersFor(day).then((data) => {
  writeFileSync(join(__dirname, '..', 'exports', 'orders.json'), `${JSON.stringify({ collect_on: day, data }, null, 2)}\n`)
  console.log(`${data.length} orders for ${day}`)
}).catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})

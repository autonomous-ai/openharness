'use strict'

// Prints the recorded orders' slips as the printer would, a ruler the paper's width above each.
const { columns } = require('../src/paper')
const { formatSlip } = require('../src/slip')
const { data } = require('../test/fixtures/tenderhob/orders.json')

const ruler = '|'.padEnd(columns() - 1, '-') + '|'
for (const order of data) console.log(`${ruler}\n${formatSlip(order)}\n`)

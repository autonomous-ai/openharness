'use strict'

// Prints the use-first and low-stock lists from the recorded Pantrywold stock, as they stood when it was fetched.
const { readFileSync } = require('node:fs')
const path = require('node:path')
const { shortDate } = require('../src/dates')
const { lowStock, useFirst, USE_FIRST_DAYS } = require('../src/stock')

const page = JSON.parse(readFileSync(path.join(__dirname, '..', 'test', 'fixtures', 'pantrywold', 'items.json'), 'utf8'))
const now = new Date(page.fetched_at)

console.log(`Use first (best before in the next ${USE_FIRST_DAYS} days)`)
for (const row of useFirst(page.data, now)) console.log(`  ${shortDate(row.bestBefore).padEnd(7)} ${row.name} (${row.onHand} on hand)`)
console.log('')
console.log('Low stock')
for (const row of lowStock(page.data)) console.log(`  ${row.name}: ${row.onHand} ${row.unit}s, reorder at ${row.reorderLevel}`)

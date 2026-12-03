// Builds build/orders.ndjson from the day's snapshot; package.json's export:nightly then loads it with garner.
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { toNdjson, toRows } = require('../src/export')

const top = join(__dirname, '..')
const orders = JSON.parse(readFileSync(join(top, 'data', 'orders.json'), 'utf8'))
const rows = toRows(orders)
mkdirSync(join(top, 'build'), { recursive: true })
writeFileSync(join(top, 'build', 'orders.ndjson'), toNdjson(rows))
console.log(`build/orders.ndjson: ${rows.length} orders`)

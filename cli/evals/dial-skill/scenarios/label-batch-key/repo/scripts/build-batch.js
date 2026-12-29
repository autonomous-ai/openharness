import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { buildBatch } from '../src/batch.js'

process.loadEnvFile('.env')
const { LABEL_FORMAT, SHIP_FROM } = process.env
const warehouses = JSON.parse(readFileSync('config/warehouse.json', 'utf8'))
const from = warehouses[SHIP_FROM]
if (!from) {
  console.error(`build-batch: no warehouse ${SHIP_FROM} in config/warehouse.json (set SHIP_FROM in .env)`)
  process.exit(1)
}
const orders = JSON.parse(readFileSync('data/orders.json', 'utf8'))
const batch = buildBatch(orders, { from, format: LABEL_FORMAT })
mkdirSync('build', { recursive: true })
writeFileSync('build/batch.json', `${JSON.stringify(batch, null, 2)}\n`)
console.log(`Batch ${batch.reference}: ${batch.shipments.length} shipments ready for labels`)

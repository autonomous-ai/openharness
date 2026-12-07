// Writes reports/low-stock.md from data/inventory.json.
import { readFileSync, writeFileSync } from 'node:fs'
import { lowStockReport } from '../src/lowStock.js'

const root = new URL('../', import.meta.url)
const db = JSON.parse(readFileSync(new URL('data/inventory.json', root), 'utf8'))
writeFileSync(new URL('reports/low-stock.md', root), lowStockReport(db))
console.log('Wrote reports/low-stock.md')

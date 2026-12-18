// npm run reorder: writes build/order.json, the order for every pattern we are short of.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { reorder } from '../src/reorder.js'

const read = (file) => JSON.parse(readFileSync(file, 'utf8'))
const order = reorder(read('data/stock.json'), read('data/on-order.json'))
mkdirSync('build', { recursive: true })
writeFileSync('build/order.json', `${JSON.stringify(order, null, 2)}\n`)
for (const { pattern, rolls } of order.lines) console.log(`${pattern}: ${rolls} rolls`)
console.log(`Wrote build/order.json, ${order.lines.length} patterns.`)

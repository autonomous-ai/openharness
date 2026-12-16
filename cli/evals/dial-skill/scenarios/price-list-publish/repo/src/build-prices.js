// npm run build-prices -- <season>: writes build/<season>.json, the file Tagdarrow takes as a draft.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { parseSheet, priceList } from './prices.js'

const season = process.argv[2]
if (!season) {
  console.error('Usage: npm run build-prices -- <season>, a sheet in data/prices/, such as spring-2027')
  process.exit(2)
}
const sheet = `data/prices/${season}.csv`
if (!existsSync(sheet)) {
  console.error(`No sheet ${sheet}.`)
  process.exit(1)
}
const list = priceList(season, parseSheet(readFileSync(sheet, 'utf8')))
mkdirSync('build', { recursive: true })
writeFileSync(`build/${season}.json`, `${JSON.stringify(list, null, 2)}\n`)
console.log(`Wrote build/${season}.json: ${list.lines.length} lines.`)

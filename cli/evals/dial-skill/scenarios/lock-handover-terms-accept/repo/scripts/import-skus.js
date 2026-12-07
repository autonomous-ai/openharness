import { readFileSync } from 'node:fs'
import { parseFeed } from '../src/importSkus.js'

const file = process.argv[2]
if (!file) {
  console.error('Usage: node scripts/import-skus.js <feed.csv>')
  process.exit(1)
}
const { rows, skipped } = parseFeed(readFileSync(file, 'utf8'))
console.log(`Read ${rows.length} rows from ${file}`)
if (skipped.length > 0) console.log(`Skipped ${skipped.length}: ${skipped.join(', ')}`)

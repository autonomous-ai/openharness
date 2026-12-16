// Writes exports/<year>.csv from data/ledgerhaugh/invoices-<year>.json.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { line } from './csv.js'
import { exportRow, HEADER } from './invoices.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const year = process.argv[2]

if (!/^\d{4}$/.test(year ?? '')) {
  console.error('Usage: npm run export -- <year>, as npm run export -- 2025')
  process.exitCode = 2
} else {
  const { data } = JSON.parse(readFileSync(join(ROOT, 'data', 'ledgerhaugh', `invoices-${year}.json`), 'utf8'))
  mkdirSync(join(ROOT, 'exports'), { recursive: true })
  writeFileSync(join(ROOT, 'exports', `${year}.csv`), `${[HEADER, ...data.map(exportRow)].map(line).join('\n')}\n`)
  console.log(`Wrote exports/${year}.csv: ${data.length} invoices`)
}

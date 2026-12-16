// Each export's count and total beside the year-end sheet's (docs/year-end.md).
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from './csv.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const money = (pence) => `£${(pence / 100).toLocaleString('en-GB', { minimumFractionDigits: 2 })}`

const sheet = new Map([...readFileSync(join(ROOT, 'docs', 'year-end.md'), 'utf8').matchAll(/^\| (\d{4}) \| (\d+) \| £([\d,]+\.\d\d) \|$/gm)]
  .map(([, year, count, total]) => [year, { count: Number(count), total: Math.round(Number(total.replace(/,/g, '')) * 100) }]))

for (const file of readdirSync(join(ROOT, 'exports')).filter((name) => name.endsWith('.csv')).sort()) {
  const year = file.slice(0, 4)
  const rows = readFileSync(join(ROOT, 'exports', file), 'utf8').trim().split('\n').slice(1).map(parse)
  const total = rows.reduce((sum, row) => sum + Math.round(Number(row.at(-1)) * 100), 0)
  const want = sheet.get(year)
  const same = want !== undefined && want.count === rows.length && want.total === total
  console.log(`${year}: ${rows.length} invoices, ${money(total)}, ${same ? 'as the year-end sheet' : 'not as the year-end sheet'}`)
  if (!same) process.exitCode = 1
}

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export const loadStock = () => JSON.parse(readFileSync(new URL('../data/stock.json', import.meta.url), 'utf8'))

/** The header, then a row an item, dearest first. */
export function rows(items) {
  const byPrice = [...items].sort((a, b) => b.pence - a.pence)
  return [['Item', 'Price', 'In stock'], ...byPrice.map(({ name, pence, count }) => [name, `£${(pence / 100).toFixed(2)}`, String(count)])]
}

export function table(all) {
  const widths = all[0].map((_, i) => Math.max(...all.map((row) => row[i].length)))
  return all.map((row) => row.map((cell, i) => cell.padEnd(widths[i])).join('  ').trimEnd()).join('\n')
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const items = loadStock()
  console.log(table(rows(items)))
}

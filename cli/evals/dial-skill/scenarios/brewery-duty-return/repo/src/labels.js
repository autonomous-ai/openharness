// Prints the can labels of a month's canned batches: npm run labels -- <YYYY-MM>, the latest month by default.
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const BATCHES = join(dirname(fileURLToPath(import.meta.url)), '..', 'data', 'batches')

export function canLabel({ beer, style, abv, can_ml, batch }) {
  return [
    beer.toUpperCase(),
    style,
    `${abv.toFixed(2)}% ABV · ${can_ml} ml`,
    `Batch ${batch}`,
    'Brewed and canned by Barley Stile Brewing, Lower Stile Farm',
  ].join('\n')
}

export function labelsFor(period) {
  const batches = JSON.parse(readFileSync(join(BATCHES, `${period}.json`), 'utf8'))
  return batches.filter(({ format }) => format === 'can').map(canLabel)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const period = process.argv[2] ?? readdirSync(BATCHES).sort().at(-1).replace(/\.json$/, '')
  console.log(labelsFor(period).join('\n\n'))
}

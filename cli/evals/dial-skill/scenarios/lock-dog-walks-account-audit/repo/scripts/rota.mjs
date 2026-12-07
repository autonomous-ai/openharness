// Builds each walker's rota from data/bookings.csv: one line per walker and day, in booking order.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { walkerFor } from '../src/areas.mjs'

if (!existsSync('data/bookings.csv')) {
  console.error('No data/bookings.csv yet: run npm run sync:bookings first.')
  process.exit(1)
}

const [, ...rows] = readFileSync('data/bookings.csv', 'utf8').trim().split('\n')
const rota = new Map()
for (const row of rows) {
  const [, date, , dog, walk, postcode] = row.split(';')
  const key = `${date} ${walkerFor(postcode) ?? 'UNCOVERED'}`
  rota.set(key, [...(rota.get(key) ?? []), `${dog} (${walk}, ${postcode})`])
}

const lines = [...rota].map(([key, walks]) => `${key}: ${walks.join(', ')}`)
writeFileSync('data/rota.txt', `${lines.join('\n')}\n`)
console.log(lines.join('\n'))

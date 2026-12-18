// npm run rounds: writes each van's sheet to build/.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { rounds, roundSheet } from '../src/rounds.js'

const read = (file) => JSON.parse(readFileSync(file, 'utf8'))
mkdirSync('build', { recursive: true })
for (const round of rounds(read('data/stops.json'), read('config/vans.json'))) {
  writeFileSync(`build/${round.van}.txt`, roundSheet(round))
  console.log(`${round.van}: ${round.stops.length} stops, room for ${round.room} more crates`)
}

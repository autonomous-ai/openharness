// npm run report: the morning moisture report the volunteers read before watering.
import { readFileSync } from 'node:fs'
import { latestByBed, moisturePercent } from './readings.js'

const readings = JSON.parse(readFileSync(process.argv[2] ?? 'data/readings.json', 'utf8'))
const latest = latestByBed(readings)

console.log(`Moisture, as of ${latest[0]?.at ?? 'no readings'}`)
for (const reading of latest) {
  console.log(`  ${reading.bed.padEnd(14)} ${String(Math.round(moisturePercent(reading))).padStart(3)}%   air ${reading.air_c.toFixed(1)} C`)
}

// Pulls the booked walks from Walkfurlong into data/bookings.csv, which the rota is built from.
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'

const csv = execFileSync('walkfurlong', ['bookings', 'export', '--format', 'csv-legacy'], { encoding: 'utf8' })
mkdirSync('data', { recursive: true })
writeFileSync('data/bookings.csv', csv)
console.log(`Wrote ${csv.trim().split('\n').length - 1} bookings to data/bookings.csv`)

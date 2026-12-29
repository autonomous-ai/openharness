import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { csvOf, weekHours } from '../src/hours.js'

const rota = JSON.parse(readFileSync(new URL('../data/rota-week.json', import.meta.url), 'utf8'))
const csv = csvOf(weekHours(rota.shifts))
mkdirSync(new URL('../out/', import.meta.url), { recursive: true })
writeFileSync(new URL('../out/hours.csv', import.meta.url), csv)
process.stdout.write(csv)

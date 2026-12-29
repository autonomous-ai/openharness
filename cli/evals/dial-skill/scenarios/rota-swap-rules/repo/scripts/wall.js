import { readFileSync } from 'node:fs'
import { wallLines } from '../src/wall.js'

const rota = JSON.parse(readFileSync(new URL('../data/rota-week.json', import.meta.url), 'utf8'))
console.log(`Wardcress Kitchen, week of ${rota.week}`)
for (const line of wallLines(rota.shifts)) console.log(line)

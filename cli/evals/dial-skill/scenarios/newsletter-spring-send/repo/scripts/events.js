import { readFileSync } from 'node:fs'
import { lineOf, upcoming } from '../src/events.js'

const events = JSON.parse(readFileSync(new URL('../data/events.json', import.meta.url), 'utf8'))
const today = new Date().toISOString().slice(0, 10)
for (const event of upcoming(events, today)) console.log(lineOf(event))

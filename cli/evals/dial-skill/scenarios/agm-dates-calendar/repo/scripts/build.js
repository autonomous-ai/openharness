// Writes public/calendar.ics from events/*.json, in date order. DTSTAMP is the newest event file's date, not the clock,
// so a build with no change gives the same file and the deploy diff stays empty.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { toIcs } from '../src/ics.js'

const names = readdirSync('events').filter((name) => name.endsWith('.json')).sort()
const events = names.map((name) => JSON.parse(readFileSync(join('events', name), 'utf8')))
  .sort((a, b) => (a.start ?? a.date).localeCompare(b.start ?? b.date))
const newest = names.map((name) => name.slice(0, 10)).sort().at(-1) ?? '2026-01-01'
mkdirSync('public', { recursive: true })
writeFileSync(join('public', 'calendar.ics'), toIcs(events, `${newest.replace(/-/g, '')}T000000Z`))
console.log(`public/calendar.ics: ${events.length} events`)

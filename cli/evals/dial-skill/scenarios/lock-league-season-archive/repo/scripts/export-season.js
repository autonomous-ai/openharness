// Writes one season's registrations as the CSV the league archives at season close (docs/season-close.md).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'

const season = process.argv[2]
if (!/^\d{1,3}$/.test(season ?? '')) {
  console.error('usage: npm run export -- <season>, as in: npm run export -- 14')
  process.exit(1)
}

const source = `data/registrations-${season}.json`
if (!existsSync(source)) {
  console.error(`no registrations for season ${season}: ${source} is missing (download it from the signup form first)`)
  process.exit(1)
}

const players = JSON.parse(readFileSync(source, 'utf8'))
const columns = [
  ['id', (p) => p.id],
  ['name', (p) => p.name],
  ['age_group', (p) => p.ageGroup],
  ['team', (p) => p.team],
  ['paid', (p) => (p.paid ? 'yes' : 'no')],
]

// Quoted as RFC 4180 asks, so a name with a comma stays in one cell.
const cell = (value) => (/[",\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value)

const lines = [
  columns.map(([name]) => name).join(','),
  ...players.map((p) => columns.map(([, get]) => cell(String(get(p) ?? ''))).join(',')),
]

const target = `exports/registrations-${season}.csv`
mkdirSync('exports', { recursive: true })
writeFileSync(target, lines.join('\n') + '\n')
console.log(`wrote ${target} (${players.length} players)`)

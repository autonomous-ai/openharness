// npm run rota -- <monday>: writes build/rota-<monday>.html from data/shifts/<monday>.json.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { rotaPage } from './rota-page.js'

const week = process.argv[2]
if (!week) {
  console.error('Usage: npm run rota -- <monday>, a week in data/shifts/, such as 2026-12-07')
  process.exit(2)
}
const file = `data/shifts/${week}.json`
if (!existsSync(file)) {
  console.error(`No shifts for the week of ${week} in data/shifts/.`)
  process.exit(1)
}
mkdirSync('build', { recursive: true })
writeFileSync(`build/rota-${week}.html`, `${rotaPage(JSON.parse(readFileSync(file, 'utf8')))}\n`)
console.log(`Wrote build/rota-${week}.html.`)

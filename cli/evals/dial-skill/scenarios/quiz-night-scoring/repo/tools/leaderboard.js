'use strict'

// Prints a night's leaderboard from its Quizthimble export (the newest in exports/ when none is named), then the
// season table from season.csv.
const { readdirSync, readFileSync } = require('node:fs')
const { join } = require('node:path')
const { scoreNight } = require('../src/score')

const root = join(__dirname, '..')
const file = process.argv[2] ?? join(root, 'exports', readdirSync(join(root, 'exports')).filter((name) => name.endsWith('.json')).sort().at(-1))
const night = JSON.parse(readFileSync(file, 'utf8'))
const when = new Date(`${night.quiz.date}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })

console.log(`${night.quiz.venue.toUpperCase()} · ${night.quiz.title} · ${when}`)
console.log(`    ${'Team'.padEnd(22)}${night.rounds.map((r) => `R${r.n}`.padStart(6)).join('')}  Total`)
for (const { place, team, rounds, total } of scoreNight(night)) {
  console.log(`${String(place).padStart(2)}  ${team.padEnd(22)}${rounds.map((p) => String(p).padStart(6)).join('')}  ${total}`)
}

const [, ...rows] = readFileSync(join(root, 'season.csv'), 'utf8').split(/\r?\n/).filter((line) => line.trim() !== '')
const season = new Map()
const nights = new Set()
for (const row of rows) {
  const [date, team, total] = row.split(',')
  nights.add(date)
  season.set(team, (season.get(team) ?? 0) + Number(total))
}
console.log(`\nSEASON (${nights.size} nights, from season.csv)`)
for (const [team, total] of [...season].sort((a, b) => b[1] - a[1])) console.log(`    ${team.padEnd(22)}${total}`)

'use strict'

// Builds a month's rota from members.csv, prints it and writes rota/<yyyy-mm>.csv, the file Shiftbramble publishes.
const { readFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { buildRota } = require('../src/rota')

const month = process.argv[2]
if (!/^\d{4}-\d{2}$/.test(month ?? '')) {
  console.error('Usage: npm run rota -- <yyyy-mm>')
  process.exit(2)
}

const root = join(__dirname, '..')
const { days, unread } = buildRota(readFileSync(join(root, 'members.csv'), 'utf8'), month)
const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTH = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

console.log(`PLOT DYKE · POLYTUNNEL WATERING · ${month}`)
for (const { date, plot, name } of days) {
  const d = new Date(`${date}T00:00:00Z`)
  const when = `${DAY[d.getUTCDay()]} ${date.slice(8)} ${MONTH[d.getUTCMonth()]}`
  console.log(name ? `${when}  plot ${plot.padStart(2)}  ${name}` : `${when}  NOBODY FREE`)
}
for (const { name, away } of unread) console.log(`\nAway dates not read for ${name}: "${away}". Counted as here.`)

const csv = ['date,plot,name', ...days.map(({ date, plot, name }) => `${date},${plot},${name}`)].join('\n')
writeFileSync(join(root, 'rota', `${month}.csv`), `${csv}\n`)
console.log(`\nWrote rota/${month}.csv`)

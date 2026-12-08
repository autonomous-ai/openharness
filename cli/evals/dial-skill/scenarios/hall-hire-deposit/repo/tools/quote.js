'use strict'

// Prints a quote as the booking page gives it: npm run quote -- main 19:00 23:00
const { quote } = require('../src/price')

const [room, start, end] = process.argv.slice(2)
if (!room || !start || !end) {
  console.error('Usage: npm run quote -- <room> <start HH:MM> <end HH:MM>')
  process.exit(2)
}
const money = (pence) => `£${(pence / 100).toFixed(2)}`
const q = quote(room, start, end)
console.log(`${q.room}, ${start} to ${end}: ${q.hours} hours × ${money(q.hourly)} = ${money(q.hire)}, deposit ${money(q.deposit)}`)

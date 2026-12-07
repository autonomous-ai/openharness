// A month's numbers from a Queuefinch ticket export: tickets by tag, and the ten slowest first replies.
const { readFileSync } = require('node:fs')
const { parseTickets } = require('./tickets')

const file = process.argv[2]
if (!file) {
  console.error('Usage: node scripts/summary.js <tickets export>')
  process.exit(2)
}
const tickets = parseTickets(readFileSync(file, 'utf8'))

const byTag = new Map()
for (const ticket of tickets) byTag.set(ticket.tag, (byTag.get(ticket.tag) ?? 0) + 1)
console.log(`${tickets.length} tickets in ${file}\n\nBy tag:`)
for (const [tag, count] of [...byTag].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) console.log(`  ${tag.padEnd(16)} ${count}`)

console.log('\nSlowest first replies:')
const hours = (minutes) => `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')} min`
for (const ticket of [...tickets].sort((a, b) => b.firstReplyMinutes - a.firstReplyMinutes).slice(0, 10)) {
  console.log(`  ${ticket.id}  ${ticket.created}  ${ticket.tag.padEnd(14)} ${ticket.priority.padEnd(7)} ${hours(ticket.firstReplyMinutes)}`)
}

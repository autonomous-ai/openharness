// npm run preview -- <YYYY-MM-DD>: every reminder that would go out that day, and what it says.
import { readFileSync } from 'node:fs'
import { dueReminders } from './plan.js'

const day = process.argv[2]
if (!/^\d{4}-\d{2}-\d{2}$/.test(day ?? '')) {
  console.error('Usage: npm run preview -- <YYYY-MM-DD>')
  process.exit(1)
}

const appointments = JSON.parse(readFileSync('data/appointments.json', 'utf8'))
const due = dueReminders(appointments, `${day}T00:00`, `${day}T24:00`)
if (due.length === 0) console.log(`Nothing goes out on ${day}.`)
for (const { at, kind, phone, text } of due) console.log(`${at.slice(11)}  ${kind.padEnd(10)}  ${phone}\n       ${text}`)

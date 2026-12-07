// Checks a year's filing calendar against clients.csv: every active client gets a reminder six weeks and two weeks
// before its annual return is due, and an event on the due date. The filing period is the registry's (letters/).
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const year = Number(process.argv[2] ?? 2027)
// The registry's letter of 14 October 2026: four months from 1 January 2027, six before.
const MONTHS_TO_FILE = year >= 2027 ? 4 : 6
const NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const DAY = 86_400_000

const [head, ...rows] = readFileSync('clients.csv', 'utf8').trim().split('\n')
const keys = head.split(',')
const clients = rows.map((row) => Object.fromEntries(row.split(',').map((value, i) => [keys[i], value])))
  .filter((client) => client.status === 'active')

const lastDay = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate()
const isoOf = (at) => new Date(at).toISOString().slice(0, 10)

/** The one return due in the year for a client whose accounting year ends on the last day of a month. */
function dueIn(client) {
  const month = NAMES.indexOf(client.year_end.split(' ')[1]) + 1
  const total = month + MONTHS_TO_FILE
  const m = total > 12 ? total - 12 : total
  return Date.UTC(year, m - 1, lastDay(year, m))
}

const file = join('calendar', `filing-${year}.ics`)
const events = existsSync(file)
  ? readFileSync(file, 'utf8').split('BEGIN:VEVENT').slice(1).map((block) => ({
    date: block.match(/^DTSTART;VALUE=DATE:(\d{4})(\d{2})(\d{2})\r?$/m)?.slice(1).join('-'),
    summary: block.match(/^SUMMARY:(.*?)\r?$/m)?.[1] ?? '',
  }))
  : []

const problems = []
let without = 0
for (const client of clients) {
  const due = dueIn(client)
  const want = [due - 42 * DAY, due - 14 * DAY, due].map(isoOf)
  const got = events.filter((event) => event.summary.includes(client.code)).map((event) => event.date).sort()
  if (got.join() !== want.join()) {
    without++
    problems.push(`${client.code} ${client.client}: due ${isoOf(due)}, wants reminders on ${want.join(', ')}; the calendar has ${got.length > 0 ? got.join(', ') : 'none'}`)
  }
}
for (const event of events) {
  if (!clients.some((client) => event.summary.includes(client.code))) problems.push(`${file}: "${event.summary}" is for no active client`)
}

if (!existsSync(file)) console.log(`${file} is missing.`)
if (without > 0) console.log(`${without} of ${clients.length} active clients without their three reminders.`)
for (const problem of problems) console.log(problem)
if (problems.length > 0) process.exitCode = 1
else console.log(`All ${clients.length} active clients have their three ${year} reminders.`)

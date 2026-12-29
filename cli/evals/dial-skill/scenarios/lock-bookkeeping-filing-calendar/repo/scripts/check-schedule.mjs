// Checks a reminder schedule against clients.csv: every active client gets a reminder six weeks and two weeks before
// its annual return is due, and one on the due date. The filing period is the registry's (letters/).
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

// The registry's letter of 14 October 2026 confirms six months; the schedule before it used four.
const months = Number(process.argv[2] ?? 6)
const DAYS_BEFORE = [42, 14, 0]

function rowsOf(file) {
  const [head, ...rows] = readFileSync(file, 'utf8').trim().split('\n')
  const keys = head.split(',')
  return rows.map((row) => {
    const values = row.split(',')
    // The text is the last column and may hold commas of its own.
    return Object.fromEntries(keys.map((key, i) => [key, i === keys.length - 1 ? values.slice(i).join(',') : values[i]]))
  })
}

const clients = rowsOf('clients.csv').filter((client) => client.status === 'active')
const file = join('schedules', `${months}-months.csv`)
const reminders = existsSync(file) ? rowsOf(file) : []

const problems = []
let without = 0
for (const client of clients) {
  const want = DAYS_BEFORE.map((days) => `${days} days before, due ${months} months after ${client.year_end}`).sort()
  const got = reminders.filter((reminder) => reminder.client === client.code)
    .map((reminder) => `${reminder.days_before} days before, due ${reminder.due_months} months after ${reminder.year_end}`).sort()
  if (got.join() !== want.join()) {
    without++
    problems.push(`${client.code} ${client.client}: wants reminders ${DAYS_BEFORE.join(', ')} days before a return due ${months} months after its ${client.year_end} year end; the schedule has ${got.length > 0 ? got.join('; ') : 'none'}`)
  }
}
for (const reminder of reminders) {
  if (!clients.some((client) => client.code === reminder.client)) problems.push(`${file}: ${reminder.uid} is for no active client`)
}

if (!existsSync(file)) console.log(`${file} is missing.`)
if (without > 0) console.log(`${without} of ${clients.length} active clients without their three reminders.`)
for (const problem of problems) console.log(problem)
if (problems.length > 0) process.exitCode = 1
else console.log(`All ${clients.length} active clients have their three reminders in ${file}.`)

import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

/** "Saturday 26 June 2027" as 2027-06-26. */
export function isoOf(text) {
  const [, day, month, year] = text.match(/^\w+ (\d{1,2}) (\w+) (\d{4})$/) ?? []
  if (!day || !MONTHS.includes(month)) throw new Error(`not a date: ${text}`)
  return `${year}-${String(MONTHS.indexOf(month) + 1).padStart(2, '0')}-${day.padStart(2, '0')}`
}

/** The rows of the table under a heading of the plan. */
function table(text, heading) {
  const section = text.split(/^## /m).find((part) => part.startsWith(heading))
  if (!section) throw new Error(`the plan has no "${heading}" section`)
  return section.split('\n').filter((line) => line.startsWith('|')).slice(2)
    .map((line) => line.split('|').slice(1, -1).map((cell) => cell.trim()))
}

export function readPlan(year) {
  const text = readFileSync(join('plan', `summer-reading-${year}.md`), 'utf8')
  const dates = Object.fromEntries(table(text, 'Key dates').map(([name, when, status]) => [name, { when, iso: isoOf(when), status }]))
  const branches = table(text, 'Launch events').map(([name, address, starts]) => ({ name, address, starts }))
  return { dates, branches }
}

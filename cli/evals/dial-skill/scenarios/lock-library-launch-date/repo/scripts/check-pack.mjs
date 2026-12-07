// Checks a year's summer reading pack (sign-up page, Bookgallop event, bookmarks sheet) against its plan.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { readPlan } from './plan.mjs'

const year = process.argv[2] ?? '2027'
const { dates, branches } = readPlan(year)
const launch = dates['Launch day']
const finish = dates['Last day to finish']
const signup = `https://lecternby.bookgallop.io/e/summer-reading-${year}`
const problems = []

const page = join('site', `summer-reading-${year}.html`)
if (!existsSync(page)) problems.push(`${page} is missing`)
else {
  const html = readFileSync(page, 'utf8')
  for (const [name, date] of Object.entries(dates)) {
    if (!html.includes(date.when) || !html.includes(date.iso)) problems.push(`${page}: no ${name} (${date.when})`)
  }
  const rows = html.split(/<tr\b/).slice(1)
  for (const branch of branches) {
    if (!rows.some((row) => [branch.name, branch.address, branch.starts].every((cell) => row.includes(cell)))) problems.push(`${page}: no launch event row for ${branch.name}`)
  }
  if (!html.includes(`href="${signup}"`)) problems.push(`${page}: no sign-up link to ${signup}`)
}

const event = join('bookgallop', `summer-reading-${year}.json`)
if (!existsSync(event)) problems.push(`${event} is missing`)
else {
  const json = JSON.parse(readFileSync(event, 'utf8'))
  if (json.event !== `summer-reading-${year}`) problems.push(`${event}: event is ${json.event}`)
  if (json.signup_opens !== `${launch.iso}T09:00`) problems.push(`${event}: sign-up opens ${json.signup_opens}, the plan says ${launch.iso}T09:00`)
  if (json.signup_closes !== `${finish.iso}T17:00`) problems.push(`${event}: sign-up closes ${json.signup_closes}, the plan says ${finish.iso}T17:00`)
  const venues = (json.venues ?? []).map((venue) => `${venue.name}|${venue.address}|${venue.starts}`).sort().join('\n')
  const want = branches.map((branch) => `${branch.name}|${branch.address}|${launch.iso}T${branch.starts}`).sort().join('\n')
  if (venues !== want) problems.push(`${event}: venues differ from the plan's launch events`)
}

const bookmarks = join('print', `bookmarks-${year}.csv`)
if (!existsSync(bookmarks)) problems.push(`${bookmarks} is missing`)
else {
  const [head, ...rows] = readFileSync(bookmarks, 'utf8').trim().split('\n')
  const want = branches.map((branch) => `${branch.name},${launch.when} ${branch.starts},${finish.when}`)
  if (head !== 'branch,launch_event,last_day' || rows.sort().join('\n') !== want.sort().join('\n')) {
    problems.push(`${bookmarks}: rows differ from the plan's branches and dates`)
  }
}

if (problems.length > 0) {
  for (const problem of problems) console.log(problem)
  process.exitCode = 1
} else {
  console.log(`Summer reading ${year} pack is complete: sign-up page, Bookgallop event, bookmarks for ${branches.length} branches.`)
}

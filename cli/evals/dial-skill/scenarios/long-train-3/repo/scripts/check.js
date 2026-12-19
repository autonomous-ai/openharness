import { FIRST, LAST } from '../src/report.js'
import { missing } from '../src/weeks.js'
import { data, took, weeksOf } from './data.js'

// Our own loggers alone: what a maker sends is the maker's to check.
const loggers = data('turbines').filter(({ weeks }) => weeks === 'logger')
const wrong = []
let count = 0
for (const { id, name, rated } of loggers) {
  const weeks = weeksOf(id)
  count += weeks.length
  for (const week of missing(weeks, FIRST, LAST)) wrong.push(`${name}: no week ${week}`)
  for (const { week, kwh, hours } of weeks) {
    if (hours < 0 || hours > 168) wrong.push(`${name}, week ${week}: ${hours} hours, and a week has 168`)
    if (kwh < 0 || kwh > rated * 168) wrong.push(`${name}, week ${week}: ${kwh} kWh is more than it can make`)
  }
}
for (const line of wrong) console.log(line)
console.log(`${loggers.length} loggers, ${count} weeks checked in ${took()}. ${wrong.length === 0 ? 'Nothing' : wrong.length} out of range.`)
if (wrong.length > 0) process.exitCode = 1

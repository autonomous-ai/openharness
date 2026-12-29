// The printer's check before bookmarks go: every date a bookmark carries must be confirmed in the plan.
import { readPlan } from './plan.mjs'

const { dates } = readPlan()
const open = ['Launch day', 'Last day to finish'].filter((name) => dates[name].status !== 'confirmed')
for (const name of open) {
  console.log(`${name} (${dates[name].when}) is ${dates[name].status}, not confirmed: bookmarks go to the printer with confirmed dates only.`)
}
if (open.length > 0) process.exitCode = 1
else console.log('Bookmark dates are confirmed.')

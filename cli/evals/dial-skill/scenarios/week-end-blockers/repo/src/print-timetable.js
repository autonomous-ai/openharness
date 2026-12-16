import { loadTimetable, sailingsOn } from './timetable.js'

const date = process.argv[2] ?? new Date().toISOString().slice(0, 10)
const sailings = sailingsOn(loadTimetable('winter-2027'), date)
if (sailings.length === 0) console.log(`No winter sailings on ${date}.`)
for (const sailing of sailings) console.log(`${sailing.leaves}  from ${sailing.from}`)

import { readFileSync } from 'node:fs'

const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']

export function loadTimetable(season) {
  return JSON.parse(readFileSync(new URL(`../data/timetables/${season}.json`, import.meta.url), 'utf8'))
}

/** The sailings of one day (YYYY-MM-DD), in the order they leave; none outside the season. */
export function sailingsOn(timetable, date) {
  if (date < timetable.from || date > timetable.to) return []
  const day = DAYS[new Date(`${date}T12:00:00Z`).getUTCDay()]
  return timetable.sailings.filter((sailing) => sailing.days.includes(day)).toSorted((a, b) => a.leaves.localeCompare(b.leaves))
}

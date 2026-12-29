'use strict'

const { dayLabel, formatTime, minutesOf } = require('./time')

/** The timetable's days from Tidewhelk's sailings: each day the boat runs, its sailings in order of departure. */
function buildDays(sailings) {
  const days = new Map()
  for (const sailing of sailings) {
    if (sailing.status === 'cancelled') continue
    const date = sailing.service_date
    if (!days.has(date)) days.set(date, [])
    days.get(date).push(sailing)
  }
  return [...days.keys()].sort().map((date) => ({
    date,
    label: dayLabel(date),
    sailings: days.get(date)
      .sort((a, b) => minutesOf(a.departs) - minutesOf(b.departs))
      .map((sailing) => ({ id: sailing.id, departs: formatTime(sailing.departs), from: sailing.from, to: sailing.to, note: sailing.note })),
  }))
}

module.exports = { buildDays }

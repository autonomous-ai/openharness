'use strict'

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** Minutes after midnight of an `HH:MM` time. */
function minutesOf(hhmm) {
  const [hours, minutes] = hhmm.split(':').map(Number)
  return hours * 60 + minutes
}

/** An `HH:MM` time from the feed as the timetable prints it. */
function formatTime(hhmm) {
  const total = minutesOf(hhmm)
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

/** The `YYYY-MM-DD` date `days` days after another. */
function addDays(isoDate, days) {
  const date = new Date(`${isoDate}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

/** A `YYYY-MM-DD` date as a day's heading: `Fri 11 Dec`. */
function dayLabel(isoDate) {
  const date = new Date(`${isoDate}T00:00:00Z`)
  return `${DAYS[date.getUTCDay()]} ${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}`
}

module.exports = { minutesOf, formatTime, addDays, dayLabel }

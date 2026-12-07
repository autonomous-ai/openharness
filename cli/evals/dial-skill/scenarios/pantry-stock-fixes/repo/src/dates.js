'use strict'

const DAY_MS = 24 * 60 * 60 * 1000
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** A best-before date from Pantrywold, as `YYYY-MM-DD`, or null when the item has none. */
function parseBestBefore(text) {
  if (!text) return null
  const [month, day, year] = text.split('/')
  return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`
}

/** Whole days from the start of `now`'s day to a `YYYY-MM-DD` date: 0 for today, negative once it has passed. */
function daysUntil(isoDate, now) {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
  return Math.round((Date.parse(`${isoDate}T00:00:00Z`) - today) / DAY_MS)
}

/** A `YYYY-MM-DD` date as the lists print it: `3 Dec`. */
function shortDate(isoDate) {
  const [, month, day] = isoDate.split('-').map(Number)
  return `${day} ${MONTHS[month - 1]}`
}

module.exports = { parseBestBefore, daysUntil, shortDate }

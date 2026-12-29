'use strict'

/** A member's away dates as they write them on the sign-up sheet in the shed, "dd/mm/yyyy-dd/mm/yyyy", or null when
 *  the column holds something else ("back after Easter"). */
function parseAway(text) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})\s*[-–]\s*(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text.trim())
  if (!m) return null
  const day = (d, mo, y) => `${d.padStart(2, '0')}/${mo.padStart(2, '0')}/${y}`
  return { from: day(m[1], m[2], m[3]), to: day(m[4], m[5], m[6]) }
}

/** A date as the sheet writes it. */
function sheetDay(date) {
  const two = (n) => String(n).padStart(2, '0')
  return `${two(date.getUTCDate())}/${two(date.getUTCMonth() + 1)}/${date.getUTCFullYear()}`
}

/** Whether a member with these away dates is away on that day, both ends included. */
function isAway(away, date) {
  if (!away) return false
  const day = sheetDay(date)
  return day >= away.from && day <= away.to
}

module.exports = { parseAway, isAway }

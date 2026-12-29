'use strict'

/** The first month's rent, in pence, for a rental starting on `startDate` (YYYY-MM-DD): the days left in that month,
 *  the start day included, as a share of its days. */
function prorate(startDate, monthlyPence) {
  const [year, month, day] = startDate.split('-').map(Number)
  const daysInMonth = new Date(Date.UTC(year, month - 1, 0)).getUTCDate()
  const daysLeft = daysInMonth - day + 1
  return Math.round((monthlyPence * daysLeft) / daysInMonth)
}

module.exports = { prorate }

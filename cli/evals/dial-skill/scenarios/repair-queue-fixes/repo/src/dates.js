'use strict'

const DAY_MS = 24 * 60 * 60 * 1000

/** Whole days from one time to a later one, as the workshop counts a wait: a bike checked in yesterday afternoon has
 *  waited 0 days until the same time today, and 1 day from then. */
function daysBetween(from, to) {
  return Math.floor((new Date(to).getTime() - new Date(from).getTime()) / DAY_MS)
}

module.exports = { daysBetween }

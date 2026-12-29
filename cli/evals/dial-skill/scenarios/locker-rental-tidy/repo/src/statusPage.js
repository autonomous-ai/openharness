'use strict'

const LABELS = {
  free: 'Free',
  reserved: 'Reserved',
  rented: 'Rented',
}

/** What a hub's board shows for a locker, from its Lockspinney status. */
function labelOf(locker) {
  return LABELS[locker.status] ?? ''
}

/** A hub's board: each locker by number, with its label. */
function boardOf(lockers, site) {
  return lockers
    .filter((locker) => locker.site === site)
    .sort((a, b) => a.number.localeCompare(b.number))
    .map((locker) => ({ number: locker.number, label: labelOf(locker) }))
}

module.exports = { boardOf, labelOf }

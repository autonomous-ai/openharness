'use strict'

const { parseCsv } = require('./csv')

const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']
const SLOTS = ['am', 'pm']
// A slot needs two qualified guards on the poolside at all times (the lido's safety plan, section 3).
const QUALIFIED_MIN = 2

/** The week's shifts from the availability export: who can take each day's am and pm, and whether that is short. Rows
 *  that do not fit the header are counted as skipped. */
function buildRota(csvText) {
  const [header, ...rows] = parseCsv(csvText)
  const guards = []
  let skipped = 0
  for (const row of rows) {
    if (row.length !== header.length) {
      skipped++
      continue
    }
    const record = Object.fromEntries(header.map((key, i) => [key, row[i]]))
    guards.push(record)
  }
  const shifts = DAYS.flatMap((day) => SLOTS.map((slot) => {
    const on = guards.filter((g) => g[day] === slot || g[day] === 'both')
    const qualified = on.filter((g) => g.qualification !== 'trainee').length
    return { day, slot, guards: on.map((g) => g.guard), short: qualified < QUALIFIED_MIN }
  }))
  return { shifts, skipped }
}

module.exports = { buildRota, DAYS, SLOTS }

'use strict'

/** The highest of a day's readings. */
function highWater(readings) {
  return readings.reduce((top, r) => (r.cdM > top.cdM ? r : top))
}

/** The tide table's high water nearest a reading's time, from the table's CSV (date,time,height_cd_m), or null when
 *  the table has none that day. */
function predictedHighWater(table, at) {
  const [, ...rows] = table.split(/\r?\n/).filter((line) => line.trim() !== '').map((line) => line.split(','))
  const day = rows.filter(([date]) => date === at.slice(0, 10))
  if (day.length === 0) return null
  const minutes = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5))
  const [, time, height] = day.reduce((best, row) => (Math.abs(minutes(row[1]) - minutes(at.slice(11, 16))) < Math.abs(minutes(best[1]) - minutes(at.slice(11, 16))) ? row : best))
  return { time, cdM: Number(height) }
}

/** How far a high water came in over the table's, when that is more than `surgeM`, else null. */
function surgeOf(high, predicted, surgeM) {
  const over = high.cdM - predicted.cdM
  return over > surgeM ? over : null
}

module.exports = { highWater, predictedHighWater, surgeOf }

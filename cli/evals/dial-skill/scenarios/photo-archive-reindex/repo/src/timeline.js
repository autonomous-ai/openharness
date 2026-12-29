'use strict'

const { yearOf } = require('./dates')

/** The photos by decade, oldest first, as the gallery's timeline shows them, and those whose date gives no year, which
 *  it leaves out. */
function byDecade(photos) {
  const decades = new Map()
  const undated = []
  for (const photo of photos) {
    const year = yearOf(photo.date)
    if (year === null) {
      undated.push(photo)
      continue
    }
    const decade = Math.floor(year / 10) * 10
    if (!decades.has(decade)) decades.set(decade, [])
    decades.get(decade).push(photo)
  }
  return { decades: [...decades.entries()].sort(([a], [b]) => a - b), undated }
}

module.exports = { byDecade }

'use strict'

const { whenOf } = require('./when')

const DAY_MS = 24 * 60 * 60 * 1000

/** Midnight UTC at the start of the week (Monday) holding `now`. */
function weekStart(now) {
  const midnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
  return midnight - ((now.getUTCDay() + 6) % 7) * DAY_MS
}

/** The rehearsal reminder for this week: when and where, and the pieces to bring. Null when there is none. */
function reminderFor(rehearsals, library, now = new Date()) {
  const start = weekStart(now)
  const next = rehearsals.find((event) => {
    const at = Date.parse(event.starts_at)
    return at >= start && at < start + 7 * DAY_MS
  })
  if (!next) return null
  const titles = next.pieces.map((id) => library.find((item) => item.id === id)?.title ?? id)
  return [
    `Rehearsal: ${whenOf(next.starts_at)}, ${next.venue}`,
    `Bring: ${titles.join('; ')}`,
    ...(next.note ? [next.note] : []),
  ].join('\n')
}

module.exports = { reminderFor }

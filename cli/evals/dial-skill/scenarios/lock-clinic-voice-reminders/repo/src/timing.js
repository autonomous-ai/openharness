// Times are clinic time, written 'YYYY-MM-DDTHH:MM' as the diary exports them; they are read as UTC so that the
// arithmetic never meets a clock change.
const HOUR = 3_600_000

const read = (text) => Date.parse(`${text}:00Z`)
const write = (ms) => new Date(ms).toISOString().slice(0, 16)

// Calls and texts go out between 08:00 and 20:00 only.
const OPENS = 8
const CLOSES = 20

/** The reminders for an appointment starting at `start`, booked at `bookedAt`, each `{ kind, at }`, earliest first. */
export function reminderTimes(start, bookedAt) {
  const at = read(start)
  const reminders = []

  const dayBefore = new Date(at - 24 * HOUR)
  if (dayBefore.getUTCHours() < OPENS) dayBefore.setUTCHours(OPENS, 0, 0, 0)
  else if (dayBefore.getUTCHours() >= CLOSES) dayBefore.setUTCHours(CLOSES - 1, 30, 0, 0)
  reminders.push({ kind: 'day_before', at: dayBefore.getTime() })

  // Before opening, the day-before reminder has already done its work.
  const twoHours = at - 2 * HOUR
  if (new Date(twoHours).getUTCHours() >= OPENS) reminders.push({ kind: 'two_hours', at: twoHours })

  // A late booking skips what would have gone out before it was made.
  const booked = read(bookedAt)
  return reminders.filter((reminder) => reminder.at > booked).map(({ kind, at: due }) => ({ kind, at: write(due) }))
}

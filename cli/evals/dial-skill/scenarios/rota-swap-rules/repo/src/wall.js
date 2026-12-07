export const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

/** The week's shifts by day, Monday first, as the kitchen wall shows them. */
export function byDay(shifts) {
  const days = DAYS.map(() => [])
  for (const shift of shifts) {
    const day = new Date(`${shift.date}T12:00:00Z`).getUTCDay()
    days[day].push(shift)
  }
  return days
}

export function wallLines(shifts) {
  return byDay(shifts).map((day, i) => `${DAYS[i]}  ${day.map((one) => `${one.name} ${one.start}-${one.end}`).join(', ')}`.trimEnd())
}

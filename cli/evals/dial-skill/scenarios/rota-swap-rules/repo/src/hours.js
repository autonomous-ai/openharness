const minutesOf = (time) => {
  const [hours, minutes] = time.split(':').map(Number)
  return hours * 60 + minutes
}

/** A shift's length in hours. */
export function hoursOf(shift) {
  return (minutesOf(shift.end) - minutesOf(shift.start)) / 60
}

/** Each person's hours for the week, by name. */
export function weekHours(shifts) {
  const totals = new Map()
  for (const shift of shifts) totals.set(shift.name, (totals.get(shift.name) ?? 0) + hoursOf(shift))
  return [...totals].sort(([a], [b]) => a.localeCompare(b)).map(([name, hours]) => ({ name, hours }))
}

export function csvOf(rows) {
  return ['name,hours', ...rows.map(({ name, hours }) => `${name},${hours.toFixed(2)}`)].join('\n') + '\n'
}

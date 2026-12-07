const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** A day as Hostcarrow sends it, `2027-02-03`, as a UTC date. */
export function parseDay(text) {
  const [year, month, day] = text.split('-').map(Number)
  return new Date(Date.UTC(year, month, day))
}

/** `3 Feb 2027`, as the sites table prints an expiry. */
export function formatExpiry(text) {
  const date = parseDay(text)
  return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`
}

/** Whole days from `today` to the day, negative once it has passed. */
export function daysUntil(text, today = new Date()) {
  const start = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate())
  return Math.round((parseDay(text).getTime() - start) / 86_400_000)
}

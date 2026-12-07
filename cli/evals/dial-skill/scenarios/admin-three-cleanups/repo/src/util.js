// Small helpers shared across the admin tool.

const DAY_MS = 24 * 60 * 60 * 1000

// A CSV field as RFC 4180 has it: quoted when it holds a comma, a quote or a line break.
export function csvEscape(value) {
  const text = value == null ? '' : String(value)
  return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
}

export function csvLine(fields) {
  return fields.map(csvEscape).join(',')
}

export function yesNo(value) {
  return value ? 'yes' : 'no'
}

// Dates in the booking system's dump are YYYY-MM-DD, or ISO date-times for check-ins; we keep them as UTC midnights.
export function parseDate(text) {
  if (!text) return null
  const date = new Date(text.length === 10 ? `${text}T00:00:00Z` : text)
  if (Number.isNaN(date.getTime())) throw new Error(`not a date: ${text}`)
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()))
}

export function formatDate(date) {
  return date ? date.toISOString().slice(0, 10) : ''
}

// The same day `months` later; a day the later month lacks (31 January plus a month) becomes its last day.
export function addMonths(date, months) {
  const target = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, 1))
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate()
  target.setUTCDate(Math.min(date.getUTCDate(), last))
  return target
}

export function daysBetween(from, to) {
  return Math.round((to.getTime() - from.getTime()) / DAY_MS)
}

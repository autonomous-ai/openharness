import { readFileSync } from 'node:fs'

export const CFP_KEYS = ['opens_at', 'closes_at', 'decisions_by']
// What Speakerholm takes: ISO 8601 with a UTC offset, to the minute or the second (docs/speakerholm-config.md).
const ISO = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?(Z|[+-]\d{2}:\d{2})$/
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const ZONES = { '+01:00': 'CET', '+02:00': 'CEST', 'Z': 'UTC', '+00:00': 'UTC' }

// The cfp block's dates from speakerholm.yml. Our config is plain enough that a line match reads it.
export function cfpDates(text = readFileSync(new URL('../speakerholm.yml', import.meta.url), 'utf8')) {
  const block = text.split(/^cfp:\s*$/m)[1] ?? ''
  return Object.fromEntries(CFP_KEYS.map((key) => {
    const found = new RegExp(`^\\s+${key}:\\s*["']?([^"'\\s#]+)`, 'm').exec(block)
    return [key, found ? found[1] : undefined]
  }))
}

// What Speakerholm refuses in the cfp dates, in its order.
export function problemsOf(dates) {
  const values = CFP_KEYS.map((key) => dates[key])
  if (values.every((value) => value === 'TBA')) return []
  const problems = []
  for (const key of CFP_KEYS) {
    if (dates[key] === undefined) problems.push(`cfp.${key}: missing`)
    else if (dates[key] === 'TBA') problems.push(`cfp.${key}: TBA while other dates are set`)
    else if (!ISO.test(dates[key]) || Number.isNaN(Date.parse(dates[key]))) problems.push(`cfp.${key}: ISO 8601 with a UTC offset, not "${dates[key]}"`)
  }
  if (problems.length) return problems
  const [opens, closes, decisions] = values.map((value) => Date.parse(value))
  if (!(opens < closes)) problems.push('cfp.opens_at: must come before closes_at')
  if (!(closes < decisions)) problems.push('cfp.closes_at: must come before decisions_by')
  return problems
}

// A date as the site shows it, in the offset it was written with: "Monday 7 December 2026, 09:00 CET".
export function siteDate(value) {
  if (value === 'TBA') return 'TBA'
  const found = ISO.exec(value)
  if (!found) throw new Error(`not a Speakerholm date: ${value}`)
  const [, year, month, day, hours, minutes, , offset] = found
  const weekday = WEEKDAYS[new Date(Date.UTC(Number(year), Number(month) - 1, Number(day))).getUTCDay()]
  return `${weekday} ${Number(day)} ${MONTHS[Number(month) - 1]} ${year}, ${hours}:${minutes} ${ZONES[offset] ?? `UTC${offset}`}`
}

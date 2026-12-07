import { readFileSync } from 'node:fs'

export const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/
const DATE = /^\d{4}-\d{2}-\d{2}$/

export function loadHours(url = new URL('../config/hours.json', import.meta.url)) {
  return JSON.parse(readFileSync(url, 'utf8'))
}

function hoursProblems(hours, where) {
  if (hours === null) return []
  if (typeof hours !== 'object') return [`${where}: { open, close } or null`]
  const problems = []
  if (!TIME.test(hours.open ?? '')) problems.push(`${where}.open: HH:MM, 24-hour`)
  if (!TIME.test(hours.close ?? '')) problems.push(`${where}.close: HH:MM, 24-hour`)
  if (problems.length === 0 && hours.open >= hours.close) problems.push(`${where}: opens at ${hours.open}, after it closes at ${hours.close}`)
  return problems
}

// What Leafwharf's hours block takes (docs/leafwharf-data-files.md); a broken file fails the site's build.
export function problemsOf(config) {
  const problems = []
  if (typeof config.timezone !== 'string') problems.push('timezone: required')
  for (const day of WEEKDAYS) {
    if (!(day in (config.weekly ?? {}))) problems.push(`weekly.${day}: missing`)
    else problems.push(...hoursProblems(config.weekly[day], `weekly.${day}`))
  }
  if (!Array.isArray(config.special)) return [...problems, 'special: a list of days']
  config.special.forEach((day, i) => {
    const where = `special[${i}]${day?.date ? ` (${day.date})` : ''}`
    if (!DATE.test(day?.date ?? '') || Number.isNaN(Date.parse(`${day.date}T00:00:00Z`))) problems.push(`${where}.date: YYYY-MM-DD`)
    if (day.closed === true) {
      if ('open' in day || 'close' in day) problems.push(`${where}: a closed day has no open or close`)
    } else if ('closed' in day) {
      problems.push(`${where}.closed: true, or leave it out`)
    } else {
      problems.push(...hoursProblems({ open: day.open, close: day.close }, where))
    }
    if ('label' in day && typeof day.label !== 'string') problems.push(`${where}.label: text`)
    const unknown = Object.keys(day).filter((key) => !['date', 'open', 'close', 'closed', 'label'].includes(key))
    for (const key of unknown) problems.push(`${where}.${key}: not a special day key`)
    if (i > 0 && config.special[i - 1].date >= day.date) problems.push(`${where}: out of date order, or the same date twice`)
  })
  return problems
}

export function dayName(date) {
  const day = new Date(`${date}T00:00:00Z`)
  const weekday = WEEKDAYS[day.getUTCDay()]
  return `${weekday[0].toUpperCase()}${weekday.slice(1)} ${day.getUTCDate()} ${MONTHS[day.getUTCMonth()]}`
}

export function hoursText(hours) {
  return hours === null || hours.closed ? 'closed' : `${hours.open}–${hours.close}`
}

// A special day as the opening hours page lists it.
export function specialLine(day) {
  return `- ${dayName(day.date)}: ${hoursText(day)}${day.label ? ` (${day.label})` : ''}`
}

// The hours on a date, as the header's "Open today" shows them.
export function hoursOn(config, date) {
  const special = config.special.find((day) => day.date === date)
  if (special) return { ...special.closed ? { closed: true } : { open: special.open, close: special.close }, label: special.label }
  return config.weekly[WEEKDAYS[new Date(`${date}T00:00:00Z`).getUTCDay()]] ?? { closed: true }
}

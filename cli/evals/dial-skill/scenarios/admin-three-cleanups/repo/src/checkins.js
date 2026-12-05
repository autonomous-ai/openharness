import { formatDate, parseDate } from './util.js'

// Visits per member in one calendar month, for the gyms' monthly report. `month` is YYYY-MM.
export function visitsInMonth(checkins, month) {
  const visits = new Map()
  for (const checkin of checkins) {
    if (formatDate(parseDate(checkin.at)).slice(0, 7) !== month) continue
    visits.set(checkin.memberId, (visits.get(checkin.memberId) ?? 0) + 1)
  }
  return visits
}

export function lastCheckIn(checkins, memberId) {
  const times = checkins.filter((checkin) => checkin.memberId === memberId).map((checkin) => checkin.at).sort()
  return times.length ? formatDate(parseDate(times.at(-1))) : ''
}

/** A month's sessions grouped by day, each day's in start order, for the timetable page. Drafts are left out. */
function byDay(sessions) {
  const days = new Map()
  for (const s of sessions.filter((x) => x.status !== 'draft')) days.set(s.day, [...(days.get(s.day) ?? []), s])
  return [...days.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([day, list]) => [day, list.sort((a, b) => a.start.localeCompare(b.start))])
}

module.exports = { byDay }

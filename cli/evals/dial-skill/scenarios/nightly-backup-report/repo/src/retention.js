// Which nightly copies Copywrack keeps (docs/backups.md): every copy of the last 30 days, and the first copy of each of
// the last 12 months.

const DAY = 86_400_000

export function kept(dates, today) {
  const now = Date.parse(`${today}T00:00:00Z`)
  const sorted = [...dates].sort()
  const firsts = new Set()
  const seen = new Set()
  for (const date of sorted) {
    const month = date.slice(0, 7)
    if (!seen.has(month)) firsts.add(date)
    seen.add(month)
  }
  return sorted.filter((date) => {
    const age = (now - Date.parse(`${date}T00:00:00Z`)) / DAY
    return age < 30 || (firsts.has(date) && age < 366)
  })
}

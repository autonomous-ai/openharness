/** Turns the week's updates into the digest message: a subject, a plain-text part and an HTML part. */

const escape = (text) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

export function buildDigest({ week, updates }, { from, list }) {
  const byTeam = new Map()
  for (const update of updates) {
    if (!byTeam.has(update.team)) byTeam.set(update.team, [])
    byTeam.get(update.team).push(update)
  }
  const teams = [...byTeam.keys()].sort()
  const count = updates.length
  const subject = `Osierknoll weekly: ${count} ${count === 1 ? 'update' : 'updates'} (week of ${week})`
  const text = teams.map((team) => [team, ...byTeam.get(team).map(({ title }) => `  - ${title}`)].join('\n')).join('\n\n')
  const html = teams.map((team) =>
    `<h2>${escape(team)}</h2>\n<ul>\n${byTeam.get(team).map(({ title }) => `  <li>${escape(title)}</li>`).join('\n')}\n</ul>`).join('\n')
  return { from, list, subject, text, html }
}

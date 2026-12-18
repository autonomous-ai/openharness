/** The catalogue: who can be heard, and in what. Raw takes are not in it. */
export function catalogue(recordings) {
  const people = new Map()
  for (const { person, title, collection } of recordings) {
    if (collection === 'field-days-raw') continue
    people.set(person, [...people.get(person) ?? [], title])
  }
  return [...people].sort(([a], [b]) => a.localeCompare(b)).map(([person, titles]) => ({ person, titles }))
}

export function toMarkdown(entries) {
  return entries.map(({ person, titles }) => `## ${person}\n\n${titles.map((title) => `- ${title}`).join('\n')}\n`).join('\n')
}

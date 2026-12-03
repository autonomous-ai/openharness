import { qm } from '../lib/analytics.js'

const MAX_RESULTS = 20

/** Scores whose title or composer holds every word of the query, titles that start with it first. */
export function searchCatalog(scores, query, userId) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  const found = scores.filter((score) => {
    const text = `${score.title} ${score.composer}`.toLowerCase()
    return words.every((word) => text.includes(word))
  })
  const first = query.trim().toLowerCase()
  found.sort((a, b) => Number(b.title.toLowerCase().startsWith(first)) - Number(a.title.toLowerCase().startsWith(first)) || a.title.localeCompare(b.title))
  const results = found.slice(0, MAX_RESULTS)
  qm.track('Catalog Searched', { userId, query: first, results: results.length })
  return results
}

import { rankV1 } from './ranking/v1.js'
import { textScore, tokenize } from './text.js'

export const PAGE_SIZE = 24

// One search, one page of results. The server passes the shopper's request as it parsed it: `query`, `page`,
// `accountId` (their account number, null when signed out), `location` ({ lat, lng } if they shared it) and `now`.
export function search(listings, request) {
  const { query, page = 1 } = request
  const terms = tokenize(query)
  const matches = listings.map((listing) => ({ listing, text: textScore(terms, listing) })).filter(({ text }) => text > 0)
  const ranked = rankV1(matches)
  const start = (page - 1) * PAGE_SIZE
  return {
    total: ranked.length,
    results: ranked.slice(start, start + PAGE_SIZE).map(({ listing }) => listing),
  }
}

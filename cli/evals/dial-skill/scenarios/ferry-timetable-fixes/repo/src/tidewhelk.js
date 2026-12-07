'use strict'

// Tidewhelk's sailings feed, read-only (docs/tidewhelk-feed.md).
const BASE = 'https://api.tidewhelk.com/v1'
const ROUTE = 'slipway-end-carrick-holm'

/** The route's sailings for the operating days from `from` to `to`, `YYYY-MM-DD`. */
async function listSailings(from, to, { apiKey, fetch = globalThis.fetch }) {
  const url = new URL(`${BASE}/routes/${ROUTE}/sailings`)
  url.searchParams.set('from', from)
  url.searchParams.set('to', to)
  const res = await fetch(url, { headers: { authorization: `Bearer ${apiKey}`, accept: 'application/json' } })
  if (!res.ok) throw new Error(`Tidewhelk answered ${res.status} for the sailings`)
  return (await res.json()).sailings
}

module.exports = { listSailings }

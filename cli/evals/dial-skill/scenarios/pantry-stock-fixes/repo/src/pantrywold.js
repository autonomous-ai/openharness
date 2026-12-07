'use strict'

// Pantrywold's API, read-only: the pantry's stock items and its donations (docs/pantrywold-stock.md,
// docs/pantrywold-donations.md).
const BASE = 'https://api.pantrywold.io/v1'

/** Every page of a Pantrywold list, with the given query. */
async function listAll(path, query, { apiKey, fetch = globalThis.fetch }) {
  const rows = []
  let cursor = null
  do {
    const url = new URL(`${BASE}/${path}`)
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value)
    if (cursor) url.searchParams.set('cursor', cursor)
    const res = await fetch(url, { headers: { authorization: `Bearer ${apiKey}`, accept: 'application/json' } })
    if (!res.ok) throw new Error(`Pantrywold answered ${res.status} for ${path}`)
    const body = await res.json()
    rows.push(...body.data)
    cursor = body.next_cursor
  } while (cursor)
  return rows
}

function listItems(opts) {
  return listAll('items', { in_stock: 'true', limit: '200' }, opts)
}

function listDonations(since, opts) {
  return listAll('donations', { since, limit: '100' }, opts)
}

module.exports = { listItems, listDonations }

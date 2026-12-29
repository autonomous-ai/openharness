'use strict'

// Choirlintel's API, read-only: members, rehearsals and the music library (docs/choirlintel-api.md).
const BASE = 'https://api.choirlintel.io/v2'

/** Every page of a Choirlintel list. */
async function listAll(path, query, { apiKey, fetch = globalThis.fetch }) {
  const rows = []
  let cursor = null
  do {
    const url = new URL(`${BASE}/${path}`)
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value)
    if (cursor) url.searchParams.set('cursor', cursor)
    const res = await fetch(url, { headers: { authorization: `Bearer ${apiKey}`, accept: 'application/json' } })
    if (!res.ok) throw new Error(`Choirlintel answered ${res.status} for ${path}`)
    const body = await res.json()
    rows.push(...body.data)
    cursor = body.next_cursor
  } while (cursor)
  return rows
}

const listMembers = (opts) => listAll('members', {}, opts)
const listRehearsals = (opts) => listAll('events', { kind: 'rehearsal' }, opts)
const listLibrary = (opts) => listAll('library', {}, opts)

module.exports = { listMembers, listRehearsals, listLibrary }

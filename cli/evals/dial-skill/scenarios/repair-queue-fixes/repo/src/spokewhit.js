'use strict'

// Spokewhit's API, read-only: the board lists the shop's open repair jobs (docs/spokewhit-jobs.md).
const BASE = 'https://api.spokewhit.com/v2'

/** Every open job, following Spokewhit's pages. */
async function listOpenJobs({ apiKey, fetch = globalThis.fetch }) {
  const jobs = []
  let cursor = null
  do {
    const url = new URL(`${BASE}/jobs`)
    url.searchParams.set('status', 'open')
    url.searchParams.set('limit', '100')
    if (cursor) url.searchParams.set('cursor', cursor)
    const res = await fetch(url, { headers: { authorization: `Bearer ${apiKey}`, accept: 'application/json' } })
    if (!res.ok) throw new Error(`Spokewhit answered ${res.status} for the open jobs`)
    const body = await res.json()
    jobs.push(...body.data)
    cursor = body.next_cursor
  } while (cursor)
  return jobs
}

module.exports = { listOpenJobs }

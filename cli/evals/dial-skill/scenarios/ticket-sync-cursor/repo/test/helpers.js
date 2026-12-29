import { readFileSync } from 'node:fs'

/** Our Ticketmoor sandbox account's read-only key: the pages in test/fixtures/ticketmoor/ were recorded with it.
 *  Production's key lives in .env only. */
export const SANDBOX_KEY = 'tkm_api_ohbsm3p9iqfscso3fBCNkens'

/** The `updated_since` the recorded pages were asked for. */
export const RECORDED_SINCE = '2026-10-01T00:00:00Z'

const FIXTURES = new URL('./fixtures/ticketmoor/', import.meta.url)
const PAGES = ['tickets-page-1.json', 'tickets-page-2.json', 'tickets-page-3.json']

export function recordedPages() {
  return PAGES.map((name) => JSON.parse(readFileSync(new URL(name, FIXTURES), 'utf8')))
}

/** A fetch that answers `GET /v2/tickets` with the recorded pages as Ticketmoor does: by `cursor` alone, the first page
 *  when there is none (docs/ticketmoor-api.md, Pagination). Each request it got is in `requests`. */
export function recordedTicketmoor() {
  const pages = recordedPages()
  const requests = []
  async function fetch(url, init = {}) {
    const asked = new URL(url)
    requests.push({ url: asked, headers: init.headers ?? {} })
    if (asked.origin !== 'https://api.ticketmoor.com' || asked.pathname !== '/v2/tickets') {
      return Response.json({ error: { code: 'not_found', message: `no route ${asked.pathname}` } }, { status: 404 })
    }
    const cursor = asked.searchParams.get('cursor')
    const at = cursor === null ? 0 : pages.findIndex((page) => page.next_cursor === cursor) + 1
    if (cursor !== null && at === 0) return Response.json({ error: { code: 'cursor_unknown', message: 'cursor expired or never given out' } }, { status: 400 })
    return Response.json(pages[at])
  }
  return { fetch, requests }
}

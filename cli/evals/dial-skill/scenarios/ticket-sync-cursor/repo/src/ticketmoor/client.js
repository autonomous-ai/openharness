const BASE_URL = 'https://api.ticketmoor.com/v2'

/** The Ticketmoor calls the sync makes (docs/ticketmoor-api.md). `fetch` is the global one unless a caller hands in
 *  another: the tests hand in one that replays recorded responses. */
export function createTicketmoorClient({ apiKey, fetch = globalThis.fetch }) {
  async function get(path, params) {
    const url = new URL(`${BASE_URL}${path}`)
    for (const [name, value] of Object.entries(params)) {
      if (value !== undefined) url.searchParams.set(name, String(value))
    }
    const response = await fetch(url, { headers: { authorization: `Bearer ${apiKey}`, accept: 'application/json' } })
    if (!response.ok) {
      const body = await response.json().catch(() => ({}))
      throw new Error(`Ticketmoor GET ${path}: HTTP ${response.status} ${body.error?.code ?? ''}`.trim())
    }
    return response.json()
  }

  return {
    /** One page of tickets updated since a time, the most a page holds. */
    listTickets: ({ updatedSince, page }) => get('/tickets', { updated_since: updatedSince, limit: 100, page }),
  }
}

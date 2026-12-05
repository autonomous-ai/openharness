/** Purseloam's REST API (docs/purseloam-api.md). Every call goes through `fetch`, so the tests can answer it. */
const API = 'https://api.purseloam.com/v2'
// The most a list call gives in one page.
const PAGE_LIMIT = 100

/** An answer of 4xx or 5xx, with Purseloam's error code (`account_not_found`, `consent_expired`, …). */
export class PurseloamError extends Error {
  constructor(status, code, message) {
    super(`Purseloam ${status} ${code}: ${message}`)
    this.status = status
    this.code = code
  }
}

export function createPurseloamClient({ apiKey, fetch = globalThis.fetch }) {
  async function get(path, query = {}) {
    const url = new URL(`${API}${path}`)
    for (const [name, value] of Object.entries(query)) if (value !== undefined) url.searchParams.set(name, String(value))
    const response = await fetch(url, { headers: { authorization: `Bearer ${apiKey}`, accept: 'application/json' } })
    const body = await response.json()
    if (!response.ok) throw new PurseloamError(response.status, body.error?.code ?? 'unknown', body.error?.message ?? 'no message')
    return body
  }

  return {
    getAccount: (accountId) => get(`/accounts/${accountId}`),
    /** Every transaction on the account, newest first, across all pages. */
    async listTransactions(accountId) {
      const transactions = []
      let cursor
      do {
        const page = await get(`/accounts/${accountId}/transactions`, { limit: PAGE_LIMIT, cursor })
        transactions.push(...page.data)
        cursor = page.next_cursor ?? undefined
      } while (cursor)
      return transactions
    },
  }
}

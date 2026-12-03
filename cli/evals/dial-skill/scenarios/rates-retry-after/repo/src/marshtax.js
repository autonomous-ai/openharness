// Marshtax rates API client. Reference: docs/marshtax-rates-api.md, copied from docs.marshtax.io.

export class MarshtaxError extends Error {
  constructor(status, error, retryAfter) {
    super(`Marshtax ${status}: ${error?.message ?? 'no message'}`)
    this.name = 'MarshtaxError'
    this.status = status
    this.type = error?.type ?? null
    // Seconds Marshtax asks us to wait before the next request; only a 429 carries it.
    this.retryAfter = retryAfter
  }
}

function retryAfterSeconds(response) {
  const value = response.headers.get('retry-after')
  return value === null ? null : Number(value)
}

export function createMarshtaxClient({ apiKey, baseUrl = 'https://api.marshtax.io/v1', fetch = globalThis.fetch }) {
  if (!apiKey) throw new Error('MARSHTAX_API_KEY is not set')

  return {
    async lookupRate({ postalCode, country = 'US' }) {
      const url = new URL(`${baseUrl}/rates`)
      url.searchParams.set('postal_code', postalCode)
      url.searchParams.set('country', country)
      const response = await fetch(url, {
        headers: { authorization: `Bearer ${apiKey}`, accept: 'application/json' },
      })
      const body = await response.json()
      if (!response.ok) throw new MarshtaxError(response.status, body.error, retryAfterSeconds(response))
      return {
        postalCode: body.postal_code,
        country: body.country,
        combinedRate: body.combined_rate,
        jurisdictions: body.jurisdictions.map(({ name, kind, rate }) => ({ name, kind, rate })),
      }
    },
  }
}

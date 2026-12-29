/** Seedtally's REST API (docs/seedtally-api.md). Every call goes through `send`, so the tests can answer it. */
const API = 'https://api.seedtally.io/v2'
// The version our notes describe; Seedtally answers each request in the version it names.
const VERSION = '2026-09'

/** An answer of 4xx or 5xx, with Seedtally's error code (`delivery_locked`, `not_found`, …). */
export class SeedtallyError extends Error {
  constructor(status, code, message) {
    super(`Seedtally ${status} ${code}: ${message}`)
    this.status = status
    this.code = code
  }
}

export function createSeedtallyClient({ apiKey, send = sendOverHttps }) {
  async function request(method, path, body) {
    const reply = await send({ method, path, headers: { authorization: `Bearer ${apiKey}`, 'seedtally-version': VERSION }, body })
    if (reply.status >= 400) {
      const error = reply.body?.error ?? {}
      throw new SeedtallyError(reply.status, error.code ?? 'unknown', error.message ?? 'no message')
    }
    return reply.body
  }

  return {
    request,
    getSubscription: (subscriptionId) => request('GET', `/subscriptions/${subscriptionId}`),
    changePlan: (subscriptionId, plan) => request('POST', `/subscriptions/${subscriptionId}`, { plan }),
    listDeliveries: async (subscriptionId) => (await request('GET', `/subscriptions/${subscriptionId}/deliveries`)).data,
  }
}

async function sendOverHttps({ method, path, headers, body }) {
  const response = await fetch(`${API}${path}`, {
    method,
    headers: body === undefined ? headers : { ...headers, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: response.status, body: await response.json() }
}

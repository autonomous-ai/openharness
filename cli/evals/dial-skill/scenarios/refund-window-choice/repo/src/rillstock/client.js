/** Rillstock's REST API (docs/rillstock-api.md). Every call goes through `send`, so the tests can answer it. */
const API = 'https://api.rillstock.com/v1'
// The version our notes in docs/ describe; Rillstock answers each request in the version it names.
const VERSION = '2026-06-01'

/** An answer of 4xx or 5xx, with Rillstock's error code (`refund_window_closed`, `order_not_delivered`, …). */
export class RillstockError extends Error {
  constructor(status, code, message) {
    super(`Rillstock ${status} ${code}: ${message}`)
    this.status = status
    this.code = code
  }
}

export function createRillstockClient({ apiKey, send = sendOverHttps }) {
  async function request(method, path, body) {
    const reply = await send({ method, path, headers: { authorization: `Bearer ${apiKey}`, 'rillstock-version': VERSION }, body })
    if (reply.status >= 400) {
      const error = reply.body?.error ?? {}
      throw new RillstockError(reply.status, error.code ?? 'unknown', error.message ?? 'no message')
    }
    return reply.body
  }

  return {
    request,
    getOrder: (orderId) => request('GET', `/orders/${orderId}`),
    cancelOrder: (orderId) => request('POST', `/orders/${orderId}/cancel`, {}),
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

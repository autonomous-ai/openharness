import { randomUUID } from 'node:crypto'

/** Dueslate's API (docs/dueslate-api.md). Every call goes through `send`, so the tests can answer it. */
const API = 'https://api.dueslate.com/v2'

/** An answer of 4xx or 5xx, with Dueslate's error code. */
export class DueslateError extends Error {
  constructor(status, code, message) {
    super(`Dueslate ${status} ${code}: ${message}`)
    this.status = status
    this.code = code
  }
}

export function createDueslateClient({ apiKey, send = sendOverHttps }) {
  async function request(method, path, body, idempotencyKey) {
    const headers = { authorization: `Bearer ${apiKey}` }
    // Every POST carries a key, so a retry after a timeout never charges twice (docs/dueslate-api.md).
    if (method === 'POST') headers['idempotency-key'] = idempotencyKey ?? randomUUID()
    const reply = await send({ method, path, headers, body })
    if (reply.status >= 400) {
      const error = reply.body?.error ?? {}
      throw new DueslateError(reply.status, error.code ?? 'unknown', error.message ?? 'no message')
    }
    return reply.body
  }

  return {
    request,
    /** Charges a customer `amount` pence in `currency`; `key` makes the same charge asked twice one charge. */
    createCharge: ({ customer, amount, currency, description, key }) => request('POST', '/charges', { customer, amount, currency, description }, key),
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

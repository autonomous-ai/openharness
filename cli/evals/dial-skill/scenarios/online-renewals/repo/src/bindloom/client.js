/** Bindloom's REST API (docs/bindloom-api.md). Every call goes through `send`, so the tests can answer it. */
const API = 'https://api.bindloom.io/v3/tenants'

/** An answer of 4xx or 5xx, with Bindloom's error code (`renewal_limit_reached`, `item_on_hold`, …). */
export class BindloomError extends Error {
  constructor(status, code, message) {
    super(`Bindloom ${status} ${code}: ${message}`)
    this.status = status
    this.code = code
  }
}

export function createBindloomClient({ apiKey, tenant = 'pebble-reach', send = sendOverHttps }) {
  async function request(method, path, body) {
    const reply = await send({ method, path, headers: { authorization: `Bearer ${apiKey}` }, body, tenant })
    if (reply.status >= 400) {
      const error = reply.body?.error ?? {}
      throw new BindloomError(reply.status, error.code ?? 'unknown', error.message ?? 'no message')
    }
    return reply.body
  }

  return {
    request,
    getLoan: (loanId) => request('GET', `/loans/${loanId}`),
    cancelHold: (holdId) => request('DELETE', `/holds/${holdId}`),
  }
}

async function sendOverHttps({ method, path, headers, body, tenant }) {
  const response = await fetch(`${API}/${tenant}${path}`, {
    method,
    headers: body === undefined ? headers : { ...headers, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: response.status, body: await response.json() }
}

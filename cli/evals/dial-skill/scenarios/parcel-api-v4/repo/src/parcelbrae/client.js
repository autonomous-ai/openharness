/** Parcelbrae's REST API (docs/parcelbrae-api.md). Every call goes through `send`, so the tests can answer it. */
const API = 'https://api.parcelbrae.com'

/** An answer of 4xx or 5xx, with Parcelbrae's error code (`not_found`, `address_unknown`, …). */
export class ParcelbraeError extends Error {
  constructor(status, code, message) {
    super(`Parcelbrae ${status} ${code}: ${message}`)
    this.status = status
    this.code = code
  }
}

export function createParcelbraeClient({ apiKey, send = sendOverHttps }) {
  async function request(method, path, body) {
    const reply = await send({ method, url: `${API}${path}`, headers: { authorization: `Bearer ${apiKey}` }, body })
    if (reply.status >= 400) {
      const error = reply.body?.error ?? {}
      throw new ParcelbraeError(reply.status, error.code ?? 'unknown', error.message ?? 'no message')
    }
    return reply.body
  }

  return {
    createShipment: (shipment) => request('POST', '/shipments', shipment),
    getShipment: (id) => request('GET', `/shipments/${id}`),
    listShipments: (status) => request('GET', `/shipments?status=${status}`),
  }
}

async function sendOverHttps({ method, url, headers, body }) {
  const response = await fetch(url, {
    method,
    headers: body === undefined ? headers : { ...headers, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: response.status, body: await response.json() }
}

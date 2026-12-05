// Saggarbook's API (docs/saggarbook-api.md). Every call goes through `send`, so the tests can answer it.
const API = 'https://api.saggarbook.io/v3'

class SaggarbookError extends Error {
  constructor(status, code, message) {
    super(`Saggarbook ${status} ${code}: ${message}`)
    this.status = status
    this.code = code
  }
}

function createSaggarbookClient({ apiKey, send = sendOverHttps }) {
  async function request(method, path, body) {
    const reply = await send({ method, path, headers: { authorization: `Bearer ${apiKey}` }, body })
    if (reply.status >= 400) {
      const error = (reply.body && reply.body.error) || {}
      throw new SaggarbookError(reply.status, error.code || 'unknown', error.message || 'no message')
    }
    return reply.body
  }

  return {
    request,
    listBookings: async (resource, from, to) =>
      (await request('GET', `/resources/${resource}/bookings?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`)).data,
    createBooking: (resource, { startsAt, endsAt, customer, note }) =>
      request('POST', `/resources/${resource}/bookings`, { starts_at: startsAt, ends_at: endsAt, customer, note }),
    cancelBooking: (booking) => request('POST', `/bookings/${booking}/cancel`, {}),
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

module.exports = { createSaggarbookClient, SaggarbookError }

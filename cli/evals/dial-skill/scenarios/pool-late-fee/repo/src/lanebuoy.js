// The Lanebuoy API client (docs/lanebuoy-api.md). `send` is injected so the tests never reach Lanebuoy.
const BASE = 'https://api.lanebuoy.com/v2'

async function fetchSend({ method, path, headers }) {
  const response = await fetch(`${BASE}${path}`, { method, headers })
  return { status: response.status, body: await response.json() }
}

export function createLanebuoyClient({ apiKey, send = fetchSend }) {
  if (!apiKey) throw new Error('LANEBUOY_API_KEY is not set (see .env.sample)')
  const headers = { authorization: `Bearer ${apiKey}`, accept: 'application/json' }
  return {
    async bookingsOn(day) {
      const { status, body } = await send({ method: 'GET', path: `/bookings?day=${encodeURIComponent(day)}`, headers })
      if (status !== 200) throw new Error(`Lanebuoy answered ${status}: ${body?.error?.code ?? 'no code'}`)
      return body.data
    },
  }
}

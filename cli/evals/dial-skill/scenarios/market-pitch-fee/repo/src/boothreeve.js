// The Boothreeve API client (docs/boothreeve-api.md). `send` is injected so the tests never reach Boothreeve.
const BASE = 'https://api.boothreeve.io/v1'

async function fetchSend({ method, path, headers, body }) {
  const response = await fetch(`${BASE}${path}`, { method, headers, body: JSON.stringify(body) })
  return { status: response.status, body: await response.json() }
}

export function createBoothreeveClient({ apiKey, send = fetchSend }) {
  if (!apiKey) throw new Error('BOOTHREEVE_API_KEY is not set (see .env.sample)')
  const headers = { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' }
  return {
    async submit(application) {
      const { status, body } = await send({ method: 'POST', path: '/applications', headers, body: application })
      if (status !== 201) throw new Error(`Boothreeve answered ${status}: ${body?.error?.code ?? 'no code'}`)
      return body.id
    },
  }
}

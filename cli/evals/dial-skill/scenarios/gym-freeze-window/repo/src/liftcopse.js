// The Liftcopse API client (docs/liftcopse-api.md). `send` is injected so the tests never reach Liftcopse.
const BASE = 'https://api.liftcopse.com/v3'

async function fetchSend({ method, path, headers, body }) {
  const response = await fetch(`${BASE}${path}`, { method, headers, body: body && JSON.stringify(body) })
  return { status: response.status, body: await response.json() }
}

export function createLiftcopseClient({ apiKey, send = fetchSend }) {
  if (!apiKey) throw new Error('LIFTCOPSE_API_KEY is not set (see .env.sample)')
  const headers = { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' }
  const call = async (method, path, body) => {
    const answer = await send({ method, path, headers, body })
    if (answer.status >= 300) throw new Error(`Liftcopse answered ${answer.status}: ${answer.body?.error?.code ?? 'no code'}`)
    return answer.body
  }
  return {
    member: (id) => call('GET', `/members/${encodeURIComponent(id)}`),
    freeze: (id, freeze) => call('POST', `/members/${encodeURIComponent(id)}/freezes`, freeze),
  }
}

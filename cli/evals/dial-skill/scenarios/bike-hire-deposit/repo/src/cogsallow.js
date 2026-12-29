// The Cogsallow API client (docs/cogsallow-api.md). `send` is injected so the tests never reach Cogsallow.
const BASE = 'https://api.cogsallow.io/v2'

async function fetchSend({ method, path, headers, body }) {
  const response = await fetch(`${BASE}${path}`, { method, headers, body: body && JSON.stringify(body) })
  return { status: response.status, body: await response.json() }
}

export function createCogsallowClient({ apiKey, send = fetchSend }) {
  if (!apiKey) throw new Error('COGSALLOW_API_KEY is not set (see .env.sample)')
  const headers = { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' }
  const call = async (method, path, body) => {
    const answer = await send({ method, path, headers, body })
    if (answer.status >= 300) throw new Error(`Cogsallow answered ${answer.status}: ${answer.body?.error?.code ?? 'no code'}`)
    return answer.body
  }
  return {
    bikes: async () => (await call('GET', '/bikes')).data,
    hire: async (hire) => (await call('POST', '/hires', hire)).id,
  }
}

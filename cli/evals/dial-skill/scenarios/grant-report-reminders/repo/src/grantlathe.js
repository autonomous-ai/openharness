// Grantlathe's tasks API, as our copy of its docs describes it. `fetch` is injected so the tests never reach Grantlathe.
const BASE = 'https://api.grantlathe.com/v1'

function createGrantlathe({ apiKey = process.env.GRANTLATHE_API_KEY, fetch = globalThis.fetch } = {}) {
  if (!apiKey) throw new Error('GRANTLATHE_API_KEY is not set (see .env.sample)')
  return {
    async createTask({ grant, title, dueOn, assignee }) {
      const res = await fetch(`${BASE}/tasks`, {
        method: 'POST',
        headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({ grant_id: grant, title, due_on: dueOn, assignee }),
      })
      const body = await res.json()
      if (!res.ok) throw Object.assign(new Error(`Grantlathe ${res.status} ${body.error?.code ?? ''}`.trim()), { status: res.status })
      return body
    },
  }
}

module.exports = { createGrantlathe }

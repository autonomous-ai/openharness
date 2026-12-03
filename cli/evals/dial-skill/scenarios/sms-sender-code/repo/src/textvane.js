// The one Textvane call we make: POST /v1/messages (https://docs.textvane.io/api/messages).
const API = 'https://api.textvane.io/v1'

async function sendSms({ apiKey, to, body, from }) {
  if (!apiKey) throw new Error('TEXTVANE_API_KEY is not set')
  const res = await fetch(`${API}/messages`, {
    method: 'POST',
    headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({ to, body, ...(from ? { from } : {}) }),
  })
  if (!res.ok) throw new Error(`Textvane ${res.status}: ${await res.text()}`)
  return res.json()
}

module.exports = { sendSms }

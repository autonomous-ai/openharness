/** A small Mailquay client: only the call the digest makes, sending one message to a list. */

const API_BASE = 'https://api.mailquay.io/v1'

export function mailquayClient({ apiKey, apiBase = API_BASE, fetch = globalThis.fetch }) {
  // The request a send makes, built apart from sending so the preview can show it.
  function sendRequest(message) {
    return {
      method: 'POST',
      url: `${apiBase}/lists/${encodeURIComponent(message.list)}/messages`,
      headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({ from: message.from, subject: message.subject, text: message.text, html: message.html }),
    }
  }

  async function send(message) {
    const { url, ...init } = sendRequest(message)
    const response = await fetch(url, init)
    if (!response.ok) throw new Error(`Mailquay answered ${response.status}: ${await response.text()}`)
    return response.json()
  }

  return { sendRequest, send }
}

/** The Kelpmail API calls the inbox makes. apiBase is the emulator in local development and Kelpmail's API in production
 *  (README.md, Production). */
export function kelpmailClient({ apiBase, secret }) {
  return {
    async ack(messageId) {
      const res = await fetch(`${apiBase}/v1/inbound/messages/${encodeURIComponent(messageId)}/ack`, {
        method: 'POST',
        headers: { authorization: `Bearer ${secret}` },
      })
      if (!res.ok) throw new Error(`Kelpmail refused the ack of ${messageId}: ${res.status}`)
    },
  }
}

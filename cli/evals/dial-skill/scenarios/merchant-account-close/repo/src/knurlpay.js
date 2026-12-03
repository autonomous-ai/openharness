// The Knurlpay calls checkout makes, over the fetch the caller passes in, so tests can answer them.
export function knurlpayClient({ apiKey, base, merchant, fetch }) {
  async function post(path, body) {
    const res = await fetch(`${base}${path}`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${apiKey}`,
        'content-type': 'application/json',
        'knurlpay-merchant': merchant,
      },
      body: JSON.stringify(body),
    })
    const answer = await res.json()
    if (!res.ok) throw new Error(`Knurlpay ${res.status}: ${answer.error?.message ?? 'request failed'}`)
    return answer
  }

  return {
    charge: ({ amount, currency, cardToken, reference }) => post('/charges', { amount, currency, card_token: cardToken, reference }),
    refund: (chargeId, amount) => post(`/charges/${chargeId}/refunds`, { amount }),
  }
}

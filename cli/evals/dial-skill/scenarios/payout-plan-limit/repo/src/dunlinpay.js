// A thin client over the Dunlinpay REST API: https://docs.dunlinpay.com/api
const BASE = process.env.DUNLINPAY_API_BASE ?? 'https://api.dunlinpay.com/v1'

export class DunlinpayError extends Error {
  constructor(status, body) {
    super(`Dunlinpay ${status} ${body.error?.code ?? 'error'}: ${body.error?.message ?? ''}`)
    this.status = status
    this.code = body.error?.code
  }
}

export function dunlinpay({ apiKey = process.env.DUNLINPAY_API_KEY, request = fetch } = {}) {
  async function post(path, body, idempotencyKey) {
    const res = await request(`${BASE}${path}`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${apiKey}`,
        'content-type': 'application/json',
        'idempotency-key': idempotencyKey,
      },
      body: JSON.stringify(body),
    })
    const json = await res.json()
    if (!res.ok) throw new DunlinpayError(res.status, json)
    return json
  }

  return {
    createPayout({ destination, amountCents, currency, method }, idempotencyKey) {
      return post('/payouts', { destination, amount: amountCents, currency, method }, idempotencyKey)
    },
  }
}

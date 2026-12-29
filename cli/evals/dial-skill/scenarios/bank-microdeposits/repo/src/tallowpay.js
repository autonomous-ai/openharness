// The one Tallowpay call the report makes: GET /v1/payouts (https://docs.tallowpay.com/api/payouts).
const API = 'https://api.tallowpay.com/v1'

async function listPayouts({ secretKey, arrivedAfter }) {
  if (!secretKey) throw new Error('TALLOWPAY_SECRET_KEY is not set')
  const query = new URLSearchParams({ arrival_after: arrivedAfter, limit: '100' })
  const res = await fetch(`${API}/payouts?${query}`, { headers: { authorization: `Bearer ${secretKey}` } })
  if (!res.ok) throw new Error(`Tallowpay ${res.status}: ${await res.text()}`)
  const { data } = await res.json()
  return data
}

module.exports = { listPayouts }

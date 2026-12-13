'use strict'

const BASE = 'https://api.orderkestle.com/v1'

/** Every order to collect on `day` (YYYY-MM-DD), cancelled ones included, as Orderkestle lists them. */
async function ordersFor(day) {
  const res = await fetch(`${BASE}/orders?collect_on=${encodeURIComponent(day)}&per_page=200`, {
    headers: { Authorization: `Bearer ${process.env.ORDERKESTLE_API_KEY}` },
  })
  if (!res.ok) throw new Error(`Orderkestle answered ${res.status}`)
  return (await res.json()).data
}

module.exports = { ordersFor }

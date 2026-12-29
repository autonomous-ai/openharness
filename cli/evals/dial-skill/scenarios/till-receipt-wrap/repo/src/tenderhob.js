'use strict'

const BASE = 'https://api.tenderhob.com/v2'

/** The click-and-collect orders that turned ready since `since`, oldest first. */
async function readyOrders(since) {
  const url = `${BASE}/orders?channel=online&status=ready&updated_since=${encodeURIComponent(since.toISOString())}`
  const res = await fetch(url, { headers: { Authorization: `Bearer ${process.env.TENDERHOB_API_KEY}` } })
  if (!res.ok) throw new Error(`Tenderhob answered ${res.status}`)
  return (await res.json()).data
}

module.exports = { readyOrders }

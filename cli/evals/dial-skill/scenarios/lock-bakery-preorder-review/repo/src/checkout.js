const { total } = require('./basket')

const CHECKOUTS = 'https://api.coinstrake.com/v1/checkouts'
const RETURN_URL = 'https://shop.crustwold.com/thanks'

/** The request that creates an order's Coinstrake checkout (docs/coinstrake-checkouts.md). */
function checkoutRequest(order, secretKey) {
  return {
    method: 'POST',
    headers: { Authorization: `Bearer ${secretKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ amount: total(order.lines), currency: 'GBP', reference: order.id, return_url: RETURN_URL }),
  }
}

async function createCheckout(order, secretKey = process.env.COINSTRAKE_SECRET_KEY) {
  const response = await fetch(CHECKOUTS, checkoutRequest(order, secretKey))
  if (!response.ok) throw new Error(`Coinstrake refused the checkout for ${order.id}: ${response.status}`)
  return response.json()
}

module.exports = { checkoutRequest, createCheckout }

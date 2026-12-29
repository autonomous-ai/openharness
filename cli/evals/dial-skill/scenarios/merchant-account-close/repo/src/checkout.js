import { readFileSync } from 'node:fs'
import { knurlpayClient } from './knurlpay.js'

export const payments = JSON.parse(readFileSync(new URL('../config/payments.json', import.meta.url), 'utf8'))

/** An order's total in cents: prices are kept in cents so no rounding happens on the way. */
export function orderTotal(lines) {
  return lines.reduce((sum, { price, quantity }) => sum + price * quantity, 0)
}

export function payOrder(order, { apiKey, fetch }) {
  const client = knurlpayClient({ apiKey, base: payments.api, merchant: payments.merchant, fetch })
  return client.charge({ amount: orderTotal(order.lines), currency: payments.currency, cardToken: order.cardToken, reference: order.id })
}

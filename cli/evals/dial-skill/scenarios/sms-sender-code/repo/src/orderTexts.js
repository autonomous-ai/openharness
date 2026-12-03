const sms = require('../config/sms.json')
const { sendSms } = require('./textvane')

const TEMPLATES = {
  shipped: (order) => `Bramblefold: order ${order.number} is on its way. Track it: ${order.trackingUrl}`,
  delivered: (order) => `Bramblefold: order ${order.number} was delivered. Thanks for shopping with us!`,
}

// No sender means Textvane picks a number from its shared pool, so the customer sees a phone number.
function orderText(event, order, config = sms) {
  const template = TEMPLATES[event]
  if (!template) throw new Error(`no order text for "${event}"`)
  return { to: order.phone, body: template(order), ...(config.sender ? { from: config.sender } : {}) }
}

async function sendOrderText(event, order, { config = sms, send = sendSms, apiKey = process.env.TEXTVANE_API_KEY } = {}) {
  if (!config.enabled || !order.phone) return null
  return send({ apiKey, ...orderText(event, order, config) })
}

module.exports = { orderText, sendOrderText }

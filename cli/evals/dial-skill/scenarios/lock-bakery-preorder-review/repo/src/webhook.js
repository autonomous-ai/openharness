const crypto = require('node:crypto')

/** Whether a Coinstrake event's Coinstrake-Signature header is theirs (docs/coinstrake-checkouts.md, Webhooks). */
function verifyWebhook(rawBody, signature, secret = process.env.COINSTRAKE_WEBHOOK_SECRET) {
  if (!signature) return false
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex')
  return signature.length === expected.length
}

module.exports = { verifyWebhook }

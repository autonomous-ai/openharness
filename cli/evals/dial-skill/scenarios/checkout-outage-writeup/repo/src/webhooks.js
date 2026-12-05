import { createHmac, timingSafeEqual } from 'node:crypto'

// Settlewisp signs each delivery as `t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">`; see
// docs/settlewisp-webhooks.md. Five minutes of clock skew, as Settlewisp's own libraries allow.
const TOLERANCE_SECONDS = 300

export function verifySignature(body, header, secret, now = Date.now()) {
  if (!secret) return { ok: false, reason: 'no signing secret configured' }
  const parts = Object.fromEntries(String(header ?? '').split(',').map((part) => part.split('=')))
  if (!parts.t || !parts.v1) return { ok: false, reason: 'malformed signature header' }
  if (Math.abs(now / 1000 - Number(parts.t)) > TOLERANCE_SECONDS) return { ok: false, reason: 'timestamp outside tolerance' }
  const expected = createHmac('sha256', secret).update(`${parts.t}.${body}`).digest()
  const given = Buffer.from(parts.v1, 'hex')
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return { ok: false, reason: 'signature mismatch' }
  return { ok: true }
}

export function handleWebhook({ body, signature }, { secret, orders, now }) {
  const verified = verifySignature(body, signature, secret, now)
  // A 400 makes Settlewisp retry the delivery for up to three days, so a fixed secret recovers every missed payment.
  if (!verified.ok) return { status: 400, error: verified.reason }
  const event = JSON.parse(body)
  if (event.type === 'payment.succeeded') orders.markPaid(event.data.order_ref, event.data.payment_id)
  return { status: 200 }
}

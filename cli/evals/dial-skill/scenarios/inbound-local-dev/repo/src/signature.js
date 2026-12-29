import { createHmac, timingSafeEqual } from 'node:crypto'

// Kelpmail refuses to deliver a message older than this, so an older signature is a replay.
const TOLERANCE_S = 300

/** Kelpmail's v1 signature: hex HMAC-SHA256 of "<timestamp>.<raw body>" (docs/kelpmail-inbound.md). */
export function sign(secret, timestamp, body) {
  return createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')
}

/** Whether a Kelpmail-Signature header (t=<unix seconds>,v1=<hex>) signs this raw body with this secret. */
export function verifySignature(header, body, secret, now = Date.now()) {
  const parts = Object.fromEntries(String(header ?? '').split(',').map((part) => part.trim().split('=')))
  const timestamp = Number(parts.t)
  if (!Number.isInteger(timestamp) || !/^[0-9a-f]{64}$/.test(parts.v1 ?? '')) return false
  if (Math.abs(now / 1000 - timestamp) > TOLERANCE_S) return false
  return timingSafeEqual(Buffer.from(parts.v1, 'hex'), Buffer.from(sign(secret, timestamp, body), 'hex'))
}

import { createHmac, timingSafeEqual } from 'node:crypto'

/** Whether a Gableship tracking webhook is Gableship's: its Gableship-Signature header is the hex HMAC-SHA256 of the
 *  raw body under the webhook secret (GABLESHIP_WEBHOOK_SECRET). */
export function verifySignature(rawBody, signature, secret) {
  const expected = Buffer.from(createHmac('sha256', secret).update(rawBody).digest('hex'))
  const given = Buffer.from(String(signature ?? ''))
  return given.length === expected.length && timingSafeEqual(given, expected)
}

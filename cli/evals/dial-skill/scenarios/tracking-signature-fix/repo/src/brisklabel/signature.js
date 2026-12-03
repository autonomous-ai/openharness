import { createHmac, timingSafeEqual } from 'node:crypto'

/** Brisklabel's replay window: an older delivery is refused even when its signature matches. */
export const TOLERANCE_SECONDS = 300

/** Whether a delivery's Brisklabel-Signature header is the one Brisklabel computes with the endpoint's signing secret
 *  (docs/brisklabel-webhooks.md). */
export function signatureMatches({ body, timestamp, signature, secret }) {
  const digest = createHmac('sha256', secret).update(body).digest('hex')
  const expected = Buffer.from(`sha256=${digest}`)
  // A secret being rolled signs each delivery twice, comma-separated: either one will do.
  return String(signature ?? '').split(',').some((one) => {
    const given = Buffer.from(one.trim())
    return given.length === expected.length && timingSafeEqual(given, expected)
  })
}

/** Whether a delivery's Brisklabel-Timestamp (Unix seconds) is within the replay window of now (ms). */
export function timestampFresh(timestamp, now) {
  const seconds = Number(timestamp)
  return Number.isInteger(seconds) && Math.abs(now / 1000 - seconds) <= TOLERANCE_SECONDS
}

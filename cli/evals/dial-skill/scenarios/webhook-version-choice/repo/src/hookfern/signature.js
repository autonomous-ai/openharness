import { createHmac, timingSafeEqual } from 'node:crypto'

/** How far a delivery's timestamp may be from our clock, as Hookfern's docs advise: an older one may be a replay. */
const TOLERANCE_S = 300

/** Whether a Hookfern-Signature header (`t=<unix seconds>,v1=<hex>`) signs this raw body with the endpoint's secret. */
export function verifySignature(body, header, secret, now = Date.now()) {
  const parts = Object.fromEntries(String(header ?? '').split(',').map((part) => part.trim().split('=')))
  const t = Number(parts.t)
  if (!Number.isInteger(t) || !parts.v1) return false
  if (Math.abs(now / 1000 - t) > TOLERANCE_S) return false
  const expected = createHmac('sha256', secret).update(`${t}.${body}`).digest()
  const given = Buffer.from(parts.v1, 'hex')
  return given.length === expected.length && timingSafeEqual(given, expected)
}

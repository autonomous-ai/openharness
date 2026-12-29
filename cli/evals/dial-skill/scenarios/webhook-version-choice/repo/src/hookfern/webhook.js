import { verifySignature } from './signature.js'

/** What we do with each event type, by its name. A type with no entry still gets a 2xx: Hookfern retries anything else
 *  for three days. */
const handlers = {
  'endpoint.ping': () => ({ status: 200, body: { ok: true } }),
}

/** One delivery to POST /hooks/hookfern: its headers (lower-case names) and its raw body, as Hookfern signed it. */
export async function handleHookfernDelivery({ headers, body }, { store, secret, now = Date.now() }) {
  if (!verifySignature(body, headers['hookfern-signature'], secret, now)) {
    return { status: 400, body: { error: 'signature mismatch' } }
  }
  const event = JSON.parse(body)
  const handle = handlers[event.type]
  if (!handle) return { status: 204 }
  return handle(event, { store })
}

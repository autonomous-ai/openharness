import { signatureMatches, timestampFresh } from './signature.js'

const TRACKING = ['tracking.updated', 'tracking.delivered', 'tracking.exception']

/** Answers one Brisklabel delivery ({ headers, body }, body raw as received). A 2xx ends Brisklabel's retries; a 401
 *  makes it try again later, so only a delivery we cannot trust gets one. */
export function handleBrisklabelDelivery({ headers, body }, { store, secret, now = Date.now() }) {
  const timestamp = headers['brisklabel-timestamp']
  if (!timestampFresh(timestamp, now)) return { status: 401, error: 'timestamp outside tolerance' }
  if (!signatureMatches({ body, timestamp, signature: headers['brisklabel-signature'], secret })) {
    return { status: 401, error: 'signature mismatch' }
  }
  const event = JSON.parse(body)
  if (TRACKING.includes(event.type)) {
    store.applyTracking(event.id, {
      reference: event.data.shipment_reference,
      status: event.data.status,
      detail: event.data.status_detail,
      occurredAt: event.data.occurred_at,
    })
  }
  return { status: 200 }
}

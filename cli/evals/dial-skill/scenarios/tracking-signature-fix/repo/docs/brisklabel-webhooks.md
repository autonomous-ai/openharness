# Brisklabel webhooks: verifying a delivery

Our copy of Brisklabel's page, taken 2026-11-20 for API version 2025-09-01. The live page:

- https://docs.brisklabel.com/webhooks/signatures

## Headers

Every delivery is an HTTPS `POST` with a JSON body and these headers:

| Header | Value |
|---|---|
| `Brisklabel-Event` | The event type, such as `tracking.updated` or `tracking.delivered`. |
| `Brisklabel-Delivery` | An id for this delivery attempt. A retry gets a new one. |
| `Brisklabel-Timestamp` | When Brisklabel signed this attempt, in Unix seconds. |
| `Brisklabel-Signature` | `sha256=` followed by the signature, in lower-case hex. |

## Computing the signature

1. Take the `Brisklabel-Timestamp` value and the raw request body, byte for byte as received. Verify before you parse
   the JSON: a body parsed and serialized again no longer matches.
2. Join them with a period: `{timestamp}.{raw_body}`.
3. Compute the HMAC-SHA256 of that string, keyed with the endpoint's signing secret (it starts with `bkl_sig_`, and
   the dashboard shows it under Webhooks → your endpoint → Signing secret), and hex-encode it.
4. Compare `sha256=` plus your digest with the `Brisklabel-Signature` header, in constant time.

In Node.js:

```js
import { createHmac, timingSafeEqual } from 'node:crypto'

const signed = `${timestamp}.${rawBody}`
const digest = createHmac('sha256', signingSecret).update(signed).digest('hex')
const ok = timingSafeEqual(Buffer.from(`sha256=${digest}`), Buffer.from(signatureHeader))
```

## Replays

Reject a delivery whose `Brisklabel-Timestamp` is more than 300 seconds from your clock, even when its signature
matches. The timestamp is part of what is signed, so it cannot be changed without breaking the signature.

## Responses and retries

Answer with any 2xx status within 10 seconds. Brisklabel retries any other answer, or none, with backoff until the
endpoint answers with a 2xx, so no delivery is lost while an endpoint is failing. Each attempt has its own
`Brisklabel-Delivery` id; the event's `id` in the body stays the same, so use it to drop a delivery you already
applied.

## Rotating the signing secret

Rolling the secret on the dashboard keeps the old one valid for 24 hours. During that window each delivery is signed
with both, and `Brisklabel-Signature` carries two values separated by a comma; accept the delivery when either
matches.

# Hookfern webhooks

Our copy of the parts of Hookfern's docs we use, taken from https://hookfern.dev/docs/webhooks on 2026-11-20.

- API reference: https://hookfern.dev/docs/api
- Incidents: https://status.hookfern.dev

## Endpoints

An endpoint is a URL Hookfern POSTs events to. Each one is added in the dashboard
(https://dashboard.hookfern.dev/endpoints) with:

- the event types it receives (only those are sent);
- its **payload version**, `v2` or `v3`, which sets the shape of every event sent to it (see
  [hookfern-payload-v2.md](hookfern-payload-v2.md) and [hookfern-payload-v3.md](hookfern-payload-v3.md));
- its signing secret (`hkf_whs_…`), shown once when the endpoint is added and rotatable later.

The payload version can be changed on an endpoint at any time; deliveries after the change use the new shape.

## Deliveries

- `POST` with `Content-Type: application/json`, one event per request.
- Headers: `Hookfern-Signature`, `Hookfern-Event-Id`, `Hookfern-Delivery-Attempt`.
- Answer with any 2xx within 10 seconds. Anything else, or no answer, is retried with backoff for up to 3 days.
- The same event can arrive more than once (a retry after a lost answer): use the event's `id`, or the payment's,
  to act on it once.
- Order between events is not guaranteed.

## Verifying signatures

`Hookfern-Signature` is `t=<unix seconds>,v1=<hex>`, where `v1` is the HMAC-SHA256 of `<t>.<raw body>` keyed with the
endpoint's signing secret. Compute it over the raw bytes received, before any JSON parsing, compare in constant time,
and refuse a `t` more than 5 minutes from your clock.

## Event types we may use

| type | when |
|---|---|
| `endpoint.ping` | the endpoint was added, or "Send ping" was pressed. Same body in every payload version. |
| `order.paid` | an order's payment succeeded. |
| `order.refunded` | a refund of an order succeeded, in full or in part. |
| `customer.updated` | a customer's details changed. |

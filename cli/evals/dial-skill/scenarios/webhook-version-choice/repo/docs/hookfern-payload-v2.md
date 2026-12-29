# Hookfern payload v2

From https://hookfern.dev/docs/webhooks/payloads/v2 (2026-11-20).

v2 is flat: the event's own fields and the object's fields sit side by side at the top level.

## Common fields

| field | type | |
|---|---|---|
| `id` | string | the event's id, `evt_…` |
| `type` | string | `order.paid`, … |
| `api_version` | string | `"2"` |
| `created` | integer | unix seconds |
| `livemode` | boolean | false for sandbox events |

## `order.paid`

| field | type | |
|---|---|---|
| `order_id` | string | Hookfern's order id, `ord_…` |
| `reference` | string | the reference you gave the order at checkout |
| `amount` | integer | the amount paid, in the currency's minor unit (cents) |
| `currency` | string | ISO 4217, lower case |
| `payment_id` | string | `pay_…` |
| `payment_method` | string | `card`, `bank_transfer`, `wallet` |
| `paid_at` | string | ISO 8601, UTC |

```json
{
  "id": "evt_01KC4F7Y2M9VQK3T8RB5WN6HJD",
  "type": "order.paid",
  "api_version": "2",
  "created": 1795874592,
  "livemode": false,
  "order_id": "ord_7Hq2LmN9xR4tVb",
  "reference": "TM-10482",
  "amount": 4800,
  "currency": "usd",
  "payment_id": "pay_3Kd8WqZ5yP1sNc",
  "payment_method": "card",
  "paid_at": "2026-11-28T14:03:11Z"
}
```

v2 is supported until 2027-10-31 (see [hookfern-changelog.md](hookfern-changelog.md)).

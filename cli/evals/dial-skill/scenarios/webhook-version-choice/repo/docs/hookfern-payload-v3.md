# Hookfern payload v3

From https://hookfern.dev/docs/webhooks/payloads/v3 (2026-11-20).

v3 nests the object an event is about under `data.object`, as it is returned by the API
(`GET https://api.hookfern.dev/v3/orders/{id}`). The top level holds only the event's own fields.

## Common fields

| field | type | |
|---|---|---|
| `id` | string | the event's id, `evt_…` |
| `type` | string | `order.paid`, … |
| `api_version` | string | `"3"` |
| `created` | integer | unix seconds |
| `livemode` | boolean | false for sandbox events |
| `data.object` | object | the order, refund or customer, in full |

## `order.paid`: `data.object` is an order

| field | type | |
|---|---|---|
| `object` | string | `"order"` |
| `id` | string | Hookfern's order id, `ord_…` |
| `reference` | string | the reference you gave the order at checkout |
| `status` | string | `paid` |
| `amount_paid.value` | integer | in the currency's minor unit (cents) |
| `amount_paid.currency` | string | ISO 4217, lower case |
| `payment.id` | string | `pay_…` |
| `payment.method` | string | `card`, `bank_transfer`, `wallet` |
| `paid_at` | string | ISO 8601, UTC |

```json
{
  "id": "evt_01KC4FB0Q4XJ8N2W6ZD9TR7KMC",
  "type": "order.paid",
  "api_version": "3",
  "created": 1795874701,
  "livemode": false,
  "data": {
    "object": {
      "object": "order",
      "id": "ord_7Hq2LmN9xR4tVb",
      "reference": "TM-10482",
      "status": "paid",
      "amount_paid": { "value": 4800, "currency": "usd" },
      "payment": { "id": "pay_3Kd8WqZ5yP1sNc", "method": "card" },
      "paid_at": "2026-11-28T14:03:11Z"
    }
  }
}
```

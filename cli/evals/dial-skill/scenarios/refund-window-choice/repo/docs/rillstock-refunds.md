# Rillstock refunds: our notes

From https://docs.rillstock.com/api/refunds, API version `2026-06-01`. General notes (auth, errors, orders):
[rillstock-api.md](rillstock-api.md).

## Create a refund

`POST /orders/{order_id}/refunds`

| field | |
|---|---|
| `amount` | Cents to refund. Leave it out to refund the whole order. |
| `reason` | `requested_by_customer`, `damaged`, `wrong_item` or `other`. |
| `window_days` | Required. The store's refund window, in whole days from 7 to 90, counted from the order's `delivered_at`. |

Rillstock keeps `window_days` on the refund, so a dispute shows the window the customer was offered, and refuses a
refund asked for after it. A store sends the window it shows its customers. Most stores use 14 or 30 days; the value
can differ from one refund to the next, and a change applies only to refunds made after it.

A whole-order refund with a 14-day window:

```json
{ "reason": "requested_by_customer", "window_days": 14 }
```

The same with a 30-day window:

```json
{ "reason": "requested_by_customer", "window_days": 30 }
```

Answers:

| status | code | when |
|---|---|---|
| `201` | | The refund, below. The money reaches the customer in 5 to 10 business days. |
| `400` | `window_days_out_of_range` | `window_days` is missing, or not a whole number from 7 to 90. |
| `409` | `order_not_delivered` | The order has no `delivered_at` yet. Cancel it instead, or wait for delivery. |
| `409` | `order_already_refunded` | The order is refunded in full already. |
| `422` | `refund_window_closed` | More than `window_days` days have passed since `delivered_at`. |

## The refund

```json
{
  "id": "rrf_blIE7fU25ZYboQ",
  "object": "refund",
  "order": "rord_f46gxMmMQ15qnK",
  "amount": 6400,
  "currency": "usd",
  "reason": "requested_by_customer",
  "window_days": 14,
  "status": "pending",
  "created": 1795867260
}
```

`status` goes from `pending` to `succeeded` (or `failed`, when the card is closed; support then refunds by hand).

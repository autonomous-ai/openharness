# Dueslate API: Charges

Copied from https://docs.dueslate.com/api/charges on 2026-06-18.

```
POST /charges
```

| field | type | |
|---|---|---|
| `customer` | string | the customer's id, `dcus_…` |
| `amount` | integer | in the minor unit, at least 30 |
| `currency` | string | `gbp`, `eur` |
| `description` | string | shown on the customer's statement, at most 120 characters |

The charge is taken from the customer's saved payment method. Answer:

```json
{
  "id": "dch_7Lm2Qx9Wv4",
  "object": "charge",
  "customer": "dcus_K4p8Tz2Ld9",
  "amount": 300,
  "currency": "gbp",
  "description": "Late fee: Tile cutter, 5 days late",
  "status": "succeeded",
  "created": 1795001234
}
```

| code | status | when |
|---|---|---|
| `amount_too_small` | 400 | `amount` is under 30 |
| `no_payment_method` | 402 | the customer has no saved payment method |
| `customer_not_found` | 404 | no such customer |

# Rillstock API: our notes

From https://docs.rillstock.com/api, API version `2026-06-01` (the one `src/rillstock/client.js` sends). Refunds have
their own page: [rillstock-refunds.md](rillstock-refunds.md).

## Requests

- Base URL: `https://api.rillstock.com/v1`
- Auth: `Authorization: Bearer <secret key>`. The store's secret keys start with `rls_key_` and live in the dashboard,
  https://dashboard.rillstock.com/developers/api-keys. Ours is in `.env` as `RILLSTOCK_API_KEY`.
- Version: `Rillstock-Version: 2026-06-01`. Without it, Rillstock answers in the version the key was made with.
- Bodies are JSON both ways. Amounts are integers in the currency's smallest unit (cents).

## Errors

Every 4xx and 5xx answer has the same body:

```json
{ "error": { "code": "order_not_found", "message": "No order rord_Ks8vQ2nLw4TbYe in this store." } }
```

The code is stable; the message is for people and can change.

## Orders

`GET /orders/{order_id}` gives the order:

```json
{
  "id": "rord_f46gxMmMQ15qnK",
  "object": "order",
  "number": "TF-3051",
  "status": "delivered",
  "currency": "usd",
  "total": 6400,
  "delivered_at": "2026-11-27T11:42:00Z"
}
```

`status` is one of `paid`, `shipped`, `delivered`, `cancelled`, `refunded`. `delivered_at` is set when the carrier
scans the parcel as delivered, and is null before.

`POST /orders/{order_id}/cancel` cancels an order that has not shipped, and refunds its payment in full. Once the order
has shipped, it answers `409 order_already_shipped`: a shipped order is refunded instead.

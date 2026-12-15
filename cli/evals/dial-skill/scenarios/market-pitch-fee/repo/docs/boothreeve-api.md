# Boothreeve API, the parts we use

Base URL `https://api.boothreeve.io/v1`, with `Authorization: Bearer <BOOTHREEVE_API_KEY>`.

## POST /applications

```json
{
  "market": "winter-night",
  "trader": "TR-1182",
  "dates": ["2026-01-09", "2026-01-16"],
  "amount": 3000,
  "currency": "gbp"
}
```

`amount` is in pence, for all the dates. Boothreeve answers `201` with the application's `id`, or `422` with
`{ "error": { "code": "amount_required" } }` when the amount is missing or not a whole number.

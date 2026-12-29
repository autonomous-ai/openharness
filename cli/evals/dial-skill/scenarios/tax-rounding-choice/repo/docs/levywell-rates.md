# Levywell: Rates API

Copied from https://docs.levywell.com/api/rates (API version 2026-09).

## Get the rates for a postal code

```
GET https://api.levywell.com/v2/rates?postal_code=98101
Authorization: Bearer <your API key>
```

Create API keys in the dashboard under Developers → API keys. Keys start with `lvw_key_`.

### Response

```json
{
  "object": "rate_set",
  "postal_code": "98101",
  "jurisdiction": "WA · Seattle",
  "effective": "2026-11-01",
  "rates": { "general": 0.1035, "groceries": 0 },
  "components": [
    { "name": "Washington State", "rate": 0.065 },
    { "name": "Local", "rate": 0.0385 }
  ]
}
```

- `rates` holds one combined rate per product category, as a decimal fraction (0.1035 is 10.35%).
- `components` is the breakdown of the `general` rate, for display only.
- Rates change on the first day of a quarter or a month; `effective` is the day this set took effect.

Levywell returns rates, not tax amounts: your system multiplies each taxable amount by its category's rate. How
amounts get to the cent is covered in [Rounding tax amounts](levywell-rounding.md).

### Errors

| status | meaning |
|---|---|
| 401 | The API key is missing or was rejected. |
| 404 | Levywell does not cover this postal code. |
| 429 | Too many requests; wait the seconds in `Retry-After`. |

Outages and maintenance: https://status.levywell.com

# Ratespindle Rates API (v2)

Copied from https://docs.ratespindle.io/v2/rates on 2026-11-12.

## Authentication

Send your API key as a bearer token on every request:

```
Authorization: Bearer rsp_key_...
```

Make and revoke keys in the dashboard at https://dashboard.ratespindle.io, under API keys. A key works for every
endpoint of your plan.

## Latest rates

```
GET https://api.ratespindle.io/v2/latest?base=USD&symbols=EUR,GBP,JPY
```

| parameter | |
|---|---|
| `base` | ISO 4217 code of the currency the rates convert from. Default `USD`. |
| `symbols` | Comma-separated ISO 4217 codes to return, up to 50. Omit it for every currency we quote. |

A `200` answer:

```json
{
  "base": "USD",
  "timestamp": "2026-11-20T15:00:00Z",
  "rates": {
    "EUR": { "mid": 0.9234, "bid": 0.9229, "ask": 0.9239 },
    "JPY": { "mid": 148.735, "bid": 148.66, "ask": 148.81 }
  }
}
```

- `mid`: the mid-market rate, halfway between what banks pay to buy and to sell the currency.
- `bid`, `ask`: the interbank buy and sell rates. The gap between them is the spread.
- `timestamp`: when the rates were last refreshed.

One unit of `base` buys `rate` units of each currency: 1 USD = 0.9234 EUR above. Ratespindle does not convert or round
amounts; see `docs/ratespindle-display-guide.md`.

## Refresh

Rates refresh every 60 seconds on Growth and above, and every 10 minutes on Starter.

## Errors

Errors answer with a JSON body `{ "error": { "type": "...", "message": "..." } }`.

| status | `type` | when |
|---|---|---|
| 400 | `unknown_currency` | a code in `base` or `symbols` is not one we quote |
| 401 | `unauthorized` | the key is missing, revoked or not recognized |
| 429 | `quota_exceeded` | the plan's monthly requests are used up; `Retry-After` says when the quota resets, in seconds |
| 503 | `rates_unavailable` | rates could not be refreshed; retry later |

## Plans and quotas

| plan | requests a month | refresh |
|---|---|---|
| Starter | 1,000 | 10 minutes |
| Growth | 100,000 | 60 seconds |
| Scale | unlimited | 60 seconds |

Every answer carries `x-quota-limit` and `x-quota-remaining`.

<!-- Copied from https://docs.marshtax.io/api/rates on 2026-10-14 for the checkout team. -->

# Rates API

Look up the combined sales tax rate for a destination, with the jurisdictions it is made of.

## GET /v1/rates

```http
GET https://api.marshtax.io/v1/rates?postal_code=94110&country=US
Authorization: Bearer <your API key>
Accept: application/json
```

| parameter | required | |
|---|---|---|
| `postal_code` | yes | The destination's postal code. |
| `country` | no | Two-letter country code. Defaults to `US`. |
| `city` | no | Narrows a postal code that spans several cities. |

API keys are created in the dashboard under Developers, API keys (`https://dashboard.marshtax.io/developers/keys`).

### Response

```json
{
  "postal_code": "94110",
  "country": "US",
  "combined_rate": 0.08625,
  "jurisdictions": [
    { "name": "California", "kind": "state", "rate": 0.06 },
    { "name": "San Francisco", "kind": "county", "rate": 0.0025 },
    { "name": "San Francisco", "kind": "city", "rate": 0 },
    { "name": "San Francisco district taxes", "kind": "district", "rate": 0.02375 }
  ],
  "effective_from": "2026-04-01"
}
```

Rates are fractions: `0.08625` is 8.625%.

### Errors

Errors have a JSON body `{"error": {"type": "...", "message": "..."}}`.

| status | type | meaning |
|---|---|---|
| 401 | `authentication_failed` | The API key is missing, revoked or rejected. |
| 404 | `unknown_postal_code` | No jurisdiction has this postal code. |
| 422 | `unsupported_country` | Marshtax does not cover this country. |
| 429 | `rate_limited` | Over your key's rate limit; see [Rate limits](marshtax-rate-limits.md). |
| 5xx | `server_error` | Something failed on our side. Safe to retry after a short wait. |

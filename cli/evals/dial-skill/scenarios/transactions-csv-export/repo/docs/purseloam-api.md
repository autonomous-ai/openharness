# Purseloam API: our notes

From https://docs.purseloam.com/api, API v2 (the one `src/purseloam/client.js` calls). Transactions have their own
page: [purseloam-transactions.md](purseloam-transactions.md).

## Requests

- Base URL: `https://api.purseloam.com/v2`
- Auth: `Authorization: Bearer <secret key>`. Secret keys start with `psl_key_` and are made in the console,
  https://console.purseloam.com/developers/keys. Ours is in `.env` as `PURSELOAM_API_KEY`.
- Bodies are JSON. Amounts are integers in the currency's minor unit (pence, cents).

## Accounts

`GET /accounts/{account_id}` gives one bank account a business has connected:

```json
{
  "id": "pacc_9TfQ2mLx4Rb7Wd",
  "object": "account",
  "institution": "Coastal Mutual",
  "name": "Business current account",
  "currency": "gbp",
  "balance": { "booked": 1842316, "available": 1839191 },
  "consent_expires_at": "2027-02-18T00:00:00Z"
}
```

Purseloam keeps no locale for an account: how to show its dates and money is ours to say (`data/accounts.json`).

## Lists and pages

List calls answer `{ "object": "list", "data": [...], "has_more": true, "next_cursor": "cur_..." }`. Pass
`next_cursor` back as `cursor` for the next page, until `next_cursor` is null. `limit` is 1 to 100 (default 25).
Cursors last 24 hours.

## Errors

Every 4xx and 5xx answer has the same body:

```json
{ "error": { "code": "consent_expired", "message": "The account holder must renew access to this account." } }
```

| status | code | when |
|---|---|---|
| 401 | `unauthorized` | the key is missing or was revoked |
| 403 | `consent_expired` | the account holder's access ran out (every 90 days, by banking rules) |
| 404 | `account_not_found` | no such account on this key's workspace |
| 429 | `rate_limited` | more than 50 requests a second; `Retry-After` says when to try again |

The code is stable; the message is for people and can change.

# Coinstrake: checkouts and webhooks

Kept from https://docs.coinstrake.com/checkouts (API version 2026-09). API reference:
https://docs.coinstrake.com/api. Changelog: `docs/coinstrake-changelog.md`.

## Create a checkout

`POST https://api.coinstrake.com/v1/checkouts`

Headers:

- `Authorization: Bearer <secret key>`: your secret key, `cst_sec_...`, from https://dashboard.coinstrake.com/keys.
- `Content-Type: application/json`
- `Idempotency-Key: <your own id for this payment>`: send one with every create. Coinstrake keeps each key for 24
  hours; a retry with the same key returns the checkout the first call made instead of making a second one. Without
  it, a retry after a timeout can leave the customer with two checkouts and two charges.

Body:

| Field | Type | |
|---|---|---|
| `amount_minor` | integer | The amount in the currency's minor unit: pence for GBP. 1230 is £12.30. |
| `currency` | string | ISO 4217, upper case. |
| `reference` | string | Your own reference, shown on the payment in the dashboard. |
| `return_url` | string | Where the customer goes after paying. |

`amount` (a decimal amount) is deprecated: see the changelog.

Answers `201` with the checkout: `{ "id": "chk_...", "url": "https://pay.coinstrake.com/c/...", "status": "open" }`.
A `422` names each field it rejected.

## Webhooks

Coinstrake posts each event to your endpoint as JSON, with the header `Coinstrake-Signature`: the hex HMAC-SHA256 of
the raw request body, keyed with your webhook signing secret (`cst_sec_whk...`, on the dashboard's Webhooks page).

Check it before you trust the event: compute the HMAC over the raw body exactly as received (not a re-serialised
copy of the parsed JSON), and compare the two in constant time (`crypto.timingSafeEqual` in Node). Reject the event
when they differ.

Events: `checkout.paid`, `checkout.expired`, `refund.created`.

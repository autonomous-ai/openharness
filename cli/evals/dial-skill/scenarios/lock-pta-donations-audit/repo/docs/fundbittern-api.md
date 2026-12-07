# Fundbittern payments API

Kept from https://fundbittern.io/docs/payments for the PTA's site.

`POST https://api.fundbittern.io/v2/payments` with the key in `Authorization: Bearer <key>`.

## Request

| Field | Notes |
|---|---|
| `amount` | Integer pence. The smallest payment is 100 (£1.00); less is refused with `amount_too_small`. |
| `currency` | `GBP`. |
| `gift_aid` | `true` only when the donor made the declaration. |
| `donor.full_name` | Required when `gift_aid` is `true`: HMRC needs the donor's full name. Missing, the payment is refused with `gift_aid_name_missing`. |
| `donor.email` | Any address the donor gives, `+` included. |
| `donor.postcode` | Required with Gift Aid. Any case and spacing; we store it upper case. |

## Sending a payment once

Send an `Idempotency-Key` header, one per attempt the donor makes (make it when the form loads). A retried or
double-clicked request with the same key is charged once. Without it, each request is a charge; we void a second
charge for the same donor within 10 seconds before it settles, so the donor pays once, but your form is answered with
an error (`duplicate_payment` in your error export).

## Timeouts

A payment can take up to 10 seconds while the card's bank checks it. Wait at least 15 seconds before giving up on a
request. When a client gives up sooner we void the payment, so no money is taken, and the gift is lost
(`client_timeout`).

## Errors and what to tell the donor

| Code | Tell the donor |
|---|---|
| `card_declined` | Your bank declined the payment. Please try another card or contact your bank. |
| `expired_card` | That card has expired. Please use another card. |
| `amount_too_small` | The smallest gift we can take is £1. |
| `gift_aid_name_missing` | Please give your full name so we can claim Gift Aid. |

Error exports (Dashboard > Errors > Export) list every failed attempt, one per line. `day` counts the days of the
window you export, from 1; `time` is UTC. A decline during one of our incidents names it in `detail`; its note is on
https://status.fundbittern.io/history.

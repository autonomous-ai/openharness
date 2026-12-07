# Coinstrake API changelog (kept from https://docs.coinstrake.com/changelog)

## 2026-09-02

- Checkouts take `amount_minor`, an integer in the currency's minor unit.
- `amount` (decimal) is deprecated. Until it is removed, Coinstrake rounds it down to a whole minor unit: an `amount`
  of 12.299999 is charged as 12.29. A later API version stops accepting it; this changelog gives notice first.

## 2026-06-10

- `Idempotency-Key` is kept for 24 hours, up from 1 hour.

## 2026-03-18

- Webhook events carry `api_version`.

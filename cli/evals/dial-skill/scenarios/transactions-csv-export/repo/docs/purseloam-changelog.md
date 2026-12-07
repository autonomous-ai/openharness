# Purseloam API changelog

Copied from https://docs.purseloam.com/changelog on 2026-11-12, the entries since our last upgrade.

## v2 (2026-09-01)

- **Amounts are signed integers in the minor unit.** v1's `amount` (a decimal string, always positive) and
  `credit_debit_indicator` are gone: money out is a negative `amount`.
- `booked_at` is a date (`YYYY-MM-DD`), not a timestamp, as banks book by day. `created_at` keeps the time.
- Lists page by `cursor` and `next_cursor`; `page` and `offset` are gone.

## v1.9 (2026-05-20)

- `403 consent_expired` replaces `401` for an account whose holder must renew access.
- Transactions have `counterparty` where the bank gives one.

# Ratespindle API changelog

Copied from https://docs.ratespindle.io/changelog on 2026-11-12, entries since we signed up.

## 2026-10-21

- `latest` answers `bid` and `ask` beside `mid` for every currency.
- `rate`, the single number each currency had (the mid-market rate), is deprecated and is removed on 2027-04-01. Read
  `mid` instead.

## 2026-09-02

- Starter plan: rates refresh every 10 minutes (was hourly).

## 2026-07-15

- `symbols` takes up to 50 codes (was 20).
- A `429` carries `Retry-After`, in seconds, until the monthly quota resets.

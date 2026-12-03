# Rillstock API changelog

Copied from https://docs.rillstock.com/changelog on 2026-11-24, the entries since our last upgrade.

## 2026-06-01

- **Refunds take a window.** `POST /orders/{order_id}/refunds` requires `window_days`, the store's refund window in
  days from 7 to 90, and answers `422 refund_window_closed` after it. The refund keeps `window_days`.
- `409 order_not_delivered` for a refund on an order with no `delivered_at`. Earlier versions refunded it.
- Orders have `delivered_at`.

## 2026-02-10

- `POST /orders/{order_id}/cancel` answers `409 order_already_shipped` instead of `400 bad_request`.
- Error bodies keep their `code` stable across versions.

## 2025-11-04

- Amounts are integers in the currency's smallest unit everywhere; decimal strings are gone.

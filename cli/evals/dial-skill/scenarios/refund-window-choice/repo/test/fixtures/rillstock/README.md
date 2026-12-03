# Recorded Rillstock answers

Bodies Rillstock's sandbox (store `tansyforge-sandbox`) answered on 2026-11-26, copied from the request log at
https://dashboard.rillstock.com/developers/logs, the customer's name and address taken out.

- `order-cancelled.json`: `POST /orders/rord_Ks8vQ2nLw4TbYe/cancel`
- `refund-window-14.json`: `POST /orders/rord_f46gxMmMQ15qnK/refunds` with `window_days` 14
- `refund-window-30.json`: the same request with `window_days` 30, after resetting the sandbox order
- `refund-window-closed.json`: a refund asked for after its window

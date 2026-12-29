# Recorded Bindloom answers

Bodies Bindloom's sandbox tenant (`pebble-reach-sandbox`) answered on 2026-11-28, copied from the request log at
https://admin.bindloom.io/integrations/logs, patron names taken out. Each renewal was made on a fresh sandbox loan.

- `loan.json`: `GET /loans/bln_Q7vT2mXk9P`
- `renewal-2-14.json`: `POST /loans/bln_Q7vT2mXk9P/renewals` with `max_renewals` 2, `period_days` 14, `allow_with_holds` false
- `renewal-3-21.json`: the same loan, `max_renewals` 3, `period_days` 21, `allow_with_holds` true
- `renewal-with-holds.json`: a loan with holds waiting, `allow_with_holds` true
- `renewal-limit-reached.json`: a loan renewed as often as `max_renewals` allows
- `item-on-hold.json`: a loan with holds waiting, `allow_with_holds` false
- `hold-cancelled.json`: `DELETE /holds/bhd_2Rm8Xq4KtL`

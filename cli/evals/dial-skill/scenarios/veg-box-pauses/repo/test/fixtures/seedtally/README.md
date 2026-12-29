# Recorded Seedtally answers

Bodies Seedtally's sandbox farm (`turnipcroft-sandbox`) answered on 2026-11-24, copied from the request log at
https://app.seedtally.io/settings/request-log, the subscriber's name and address taken out.

- `subscription.json`: `GET /subscriptions/ssub_7Qd2LmW9xKe4Rt`
- `deliveries.json`: `GET /subscriptions/ssub_7Qd2LmW9xKe4Rt/deliveries`
- `plan-changed.json`: `POST /subscriptions/ssub_7Qd2LmW9xKe4Rt` with `plan` `large`
- `pause-skip.json`: `POST /subscriptions/ssub_7Qd2LmW9xKe4Rt/deliveries/sdl_Pw4Tz9Lk2Hq7Vn/pause` with `billing` `skip`
- `pause-credit.json`: the same request with `billing` `credit`, after undoing the first pause
- `delivery-locked.json`: a pause asked for less than 24 hours before delivery
- `unauthorized.json`: a request with a revoked key

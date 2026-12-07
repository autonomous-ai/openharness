# Recorded Purseloam answers

Bodies Purseloam's sandbox answered on 2026-11-30, copied from the request log at
https://console.purseloam.com/developers/logs. The sandbox mirrors the Harbour Lane Bakery current account
(`hl-current`, Purseloam account `pacc_9TfQ2mLx4Rb7Wd`), with names of people taken out.

- `account-hl-current.json`: `GET /accounts/pacc_9TfQ2mLx4Rb7Wd`
- `transactions-page-1.json`: `GET /accounts/pacc_9TfQ2mLx4Rb7Wd/transactions?limit=100`, the first page
- `transactions-page-2.json`: the same with `cursor=cur_4Ftq8Lw2Vx7Rk1`, the last page
- `consent-expired.json`: the 403 body for an account whose holder has not renewed access

The pages are smaller than the 100 we ask for because the sandbox pages by 8.

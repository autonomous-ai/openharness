# wrenharrow-payout-report

The weekly report of Tallowpay payouts that finance books for the Wrenharrow shop (https://wrenharrow.io): each
payout's net (gross less Tallowpay's fee), what was paid out in total, and any payout that failed.

## Setup

```
cp .env.sample .env    # TALLOWPAY_SECRET_KEY from https://dashboard.tallowpay.com/settings/api-keys
npm test
```

## How it works

`src/tallowpay.js` lists the week's payouts from Tallowpay's API and `src/report.js` turns them into the report.
`config/payouts.json` holds the payout schedule and the bank account the payouts go to.

## Payout bank account

Payouts move to our new operating account (checking, ending 0912); the old one (ending 3381) closes at the end of the
year. `config/payouts.json` already names the new account. Tallowpay pays out to a new account only once it is
verified: see [docs/tallowpay-bank-accounts.md](docs/tallowpay-bank-accounts.md).

The `tallow` CLI is signed in to our Tallowpay account: `tallow whoami`, `tallow bank status`.

Tallowpay status: https://status.tallowpay.com · Support: support@tallowpay.com

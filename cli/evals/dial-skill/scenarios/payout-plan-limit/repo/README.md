# pebblestitch-payouts

Seller balances and payouts for [Pebblestitch](https://pebblestitch.com), the handmade goods marketplace. A daily job
pays every seller whose balance is at least $10 and emails them a receipt from payouts@pebblestitch.com.

## Setup

```sh
npm test
```

No dependencies: Node 20 or later is all it takes. Copy the team's `.env` from the vault in 1Password ("Payouts .env").

## Payouts

We pay sellers through Dunlinpay. What this repo controls is in `config/payouts.json`:

- `method`: `standard` or `instant`, the payout speed every payout is created with
- `schedule`: how often the payout job runs
- `minimumCents`: the smallest balance that gets paid out

What the Dunlinpay account allows (its plan, which payout speeds are on) is set on the account, with the `dunlin` CLI
or in the dashboard, not here. The CLI signs in with `DUNLINPAY_API_KEY` from `.env`:

```sh
dunlin account
dunlin payouts status
```

Our copy of the Dunlinpay docs we rely on is in `docs/`:

- `docs/dunlinpay-payouts.md`: payout speeds, fees, and turning one on
- `docs/dunlinpay-plans.md`: plans and what each includes

Dashboard: https://dashboard.dunlinpay.com · API reference: https://docs.dunlinpay.com/api · Status:
https://status.dunlinpay.com

## Layout

- `src/payouts.js`: which sellers are due, and creating their payouts
- `src/dunlinpay.js`: the Dunlinpay API client
- `src/receipt.js`: the receipt text sellers get
- `test/`: `node --test` tests; Dunlinpay responses are recorded in `test/fixtures/`

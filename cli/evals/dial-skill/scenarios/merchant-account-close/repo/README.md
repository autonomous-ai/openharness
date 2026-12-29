# sloeburrow-shop

Checkout for the Sloeburrow coffee shop, live at https://shop.sloeburrow.com

```sh
npm test    # node --test
```

## Payments

Card payments go through Knurlpay. `config/payments.json` names the merchant account checkout charges to.

Our Knurlpay organization has two merchant accounts:

- `sloeburrow`: the account checkout charges to since 3.2.0
- `northside`: the account from the Northside café's till, which the shop shared until 3.2.0

The `knurl` CLI signs in with `KNURLPAY_API_KEY` from `.env`. Our notes on merchant accounts, payouts and the CLI are
in `docs/knurlpay-accounts.md`.

- Dashboard: https://dashboard.knurlpay.com
- Payouts: https://dashboard.knurlpay.com/payouts
- Status: https://status.knurlpay.com

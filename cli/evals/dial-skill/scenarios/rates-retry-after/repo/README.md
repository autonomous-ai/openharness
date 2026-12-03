# saltmercer-checkout

Checkout pricing for the Salt Mercer shop at https://shop.saltmercer.io: cart totals and the sales tax we charge on
them.

## Sales tax

Tax rates come from Marshtax's rates API, looked up by the shipping address's postal code (`src/marshtax.js`).
`src/checkout.js` turns the rate into whole cents for the order.

- API reference: `docs/marshtax-rates-api.md` and `docs/marshtax-rate-limits.md`, copied from https://docs.marshtax.io
- Dashboard and API keys: https://dashboard.marshtax.io
- Status: https://status.marshtax.io

Copy `.env.sample` to `.env` and fill in `MARSHTAX_API_KEY`, then start anything that talks to Marshtax with
`node --env-file=.env`.

## Tests

```sh
npm test
```

The tests replay responses recorded from Marshtax (`test/fixtures/marshtax/`) and never call the API.

Questions about checkout: checkout@saltmercer.io

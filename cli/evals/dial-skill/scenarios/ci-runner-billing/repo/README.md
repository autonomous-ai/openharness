# quernvale-shop

The shop for [Quernvale](https://quernvale.dev), stone-ground flour by the bag and by the sack: the catalog, the cart
and checkout. Live at https://shop.quernvale.dev, staging at https://staging.quernvale.dev.

## Setup

```sh
npm test
npm run e2e
```

No dependencies: Node 22 or later is all it takes. Copy the team's `.env` from the vault in 1Password ("Shop .env").

## Layout

- `src/catalog.js`: the bags and sacks we sell, prices in cents
- `src/cart.js`: the cart, its totals and shipping
- `src/money.js`: prices as customers see them
- `test/`: unit tests, run by `npm test`
- `e2e/`: the checkout suite, run by `npm run e2e`
- `scripts/lint.js`: `npm run lint`

## CI

CI runs on Kilnrun; the pipeline is `.kilnrun.yml`. Runners, volume and what CI costs us are in `docs/ci-notes.md`;
our copy of Kilnrun's runner docs is `docs/kilnrun-runners.md`.

```sh
kilnrun whoami
kilnrun runners list
```

Dashboard: https://app.kilnrun.dev/quernvale · Docs: https://docs.kilnrun.dev · Status: https://status.kilnrun.dev

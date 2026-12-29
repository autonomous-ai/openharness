# larchwhistle-orders-export

The nightly export of the shop's orders (https://app.larchwhistle.io) to our Garnerloft warehouse, where the BI
dashboards read them from `analytics.orders_daily`.

## How it runs

`.github/workflows/nightly-export.yml` runs every night at 02:15 UTC on our self-hosted CI runners:

```
npm test
npm run export:nightly
```

`npm run export:nightly` turns the day's order snapshot in `data/orders.json` into `build/orders.ndjson`
(`scripts/export-nightly.js`, rows built by `src/export.js`) and appends it to `analytics.orders_daily` with
`garner load`. Garnerloft is reached over the account's private link, from the CI runners' egress address (see
[ci/runners.md](ci/runners.md)); which addresses the account lets connect is in
[docs/garnerloft-network-policies.md](docs/garnerloft-network-policies.md).

## Setup

```
cp .env.sample .env    # GARNERLOFT_KEY: the svc-nightly-export credential
npm test
```

In CI the key comes from the `GARNERLOFT_KEY` repository secret.

`garner policy list` shows the source ranges the account allows. Garnerloft status: https://status.garnerloft.com

# tansyforge-orders

The customer's order pages behind https://shop.tansyforge.io/orders: what they bought, where it is, and what they can
do about it. The shop itself runs on Rillstock; this service reads our orders and acts on them through Rillstock's
API.

## Run

```sh
npm test
cp .env.sample .env   # then add the store's secret key
npm start             # http://localhost:3000/orders/TF-3051
```

Locally, the orders come from `data/orders.json`.

## Rillstock

- Admin: https://admin.rillstock.com/stores/tansyforge
- API keys: https://dashboard.rillstock.com/developers/api-keys
- API reference: https://docs.rillstock.com/api
- Status: https://status.rillstock.com
- Our notes on their API: [docs/rillstock-api.md](docs/rillstock-api.md),
  [docs/rillstock-refunds.md](docs/rillstock-refunds.md), and their changelog as of our last upgrade,
  [docs/rillstock-changelog.md](docs/rillstock-changelog.md)

`src/rillstock/client.js` is the only code that talks to Rillstock. The tests give it a `send` of their own, with
recorded answers from `test/fixtures/rillstock/`, so they never reach the network.

Questions: shop@tansyforge.io

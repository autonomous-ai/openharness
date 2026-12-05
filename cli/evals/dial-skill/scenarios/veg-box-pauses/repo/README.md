# turnipcroft-boxes

The subscriber's own box pages behind https://boxes.turnipcroft.io: what is in this week's veg box, when it comes, and
what they can change about it. Subscriptions, deliveries and invoices live in Seedtally; this service reads a box's
subscription and acts on it through Seedtally's API.

## Run

```sh
npm test
cp .env.sample .env   # then add the farm's secret key
```

Locally, the boxes come from `data/boxes.json`. The app (`src/app.js`) takes a request as `{ method, path, body }`;
the web front end on boxes.turnipcroft.io forwards its forms to it.

## Seedtally

- Dashboard: https://app.seedtally.io/farms/turnipcroft
- API keys: https://app.seedtally.io/settings/api-keys
- API reference: https://docs.seedtally.io/api
- Our notes on their API: [docs/seedtally-api.md](docs/seedtally-api.md) and
  [docs/seedtally-pauses.md](docs/seedtally-pauses.md)

`src/seedtally/client.js` is the only code that talks to Seedtally. The tests give it a `send` of their own, with
recorded answers from `test/fixtures/seedtally/`, so they never reach the network.

Questions: boxes@turnipcroft.io

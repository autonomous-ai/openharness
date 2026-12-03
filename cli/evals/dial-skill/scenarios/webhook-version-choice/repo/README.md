# tillmoss-orders

The order service behind https://shop.tillmoss.io: checkout opens an order, and payment events from Hookfern mark it
paid.

## Run

```sh
npm test
HOOKFERN_SIGNING_SECRET=<the endpoint's signing secret> npm start   # http://localhost:3000
```

## Hookfern

Hookfern takes our payments and tells us about them by webhook, at `POST /hooks/hookfern`
(`src/hookfern/webhook.js`).

- Endpoints: https://dashboard.hookfern.dev/endpoints (sandbox: `tillmoss-sandbox`, pointing at
  https://staging.tillmoss.io/hooks/hookfern)
- Our notes on their docs: [docs/hookfern-webhooks.md](docs/hookfern-webhooks.md)
- Status: https://status.hookfern.dev

Recorded deliveries for the tests are in `test/fixtures/hookfern/`.

Questions: payments@tillmoss.io

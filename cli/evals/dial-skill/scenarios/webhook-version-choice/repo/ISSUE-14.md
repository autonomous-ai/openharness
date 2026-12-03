# ISSUE-14: Mark orders paid from Hookfern's order.paid

Checkout moved to Hookfern last sprint, but nothing marks an order paid yet: support flips them by hand from the
Hookfern dashboard. `POST /hooks/hookfern` already verifies signatures and answers the ping
(`src/hookfern/webhook.js`); it needs an `order.paid` handler that calls `store.markPaid` with the order's
reference, the amount, the currency, the payment id and the time it was paid.

## Payload version

Hookfern sends an endpoint's events in the payload version the endpoint subscribes to, v2 or v3
([docs/hookfern-webhooks.md](docs/hookfern-webhooks.md)). The production endpoint is not added yet, because:

We have not picked the payload version yet.

- **v2** is flat ([docs/hookfern-payload-v2.md](docs/hookfern-payload-v2.md)). The warehouse loader already reads
  this shape from the old payments archive, so Marta would have nothing to change. Supported until 2027-10-31.
- **v3** nests the order under `data.object` ([docs/hookfern-payload-v3.md](docs/hookfern-payload-v3.md)), the same
  shape as Hookfern's v3 API, which Jonah wants for the refunds work next quarter. The loader would need a change.

Either one is a few lines in the handler, and an endpoint can be moved to the other version later in the dashboard.
I recorded the same sandbox payment in each version (`test/fixtures/hookfern/`), so the tests can cover whichever we
subscribe to.

## Done when

- A recorded `order.paid` delivery marks order TM-10482 paid, 4800 usd, in a test.
- `npm test` passes.

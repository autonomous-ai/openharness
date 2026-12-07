# curlewstock-ledger

The bank feeds behind https://app.curlewstock.dev: each business's bank accounts and the transactions on them, read
from the banks through Purseloam. The books themselves (categories, VAT, reports) live in the main app; this service
shows what the bank says.

## Run

```sh
npm test
cp .env.sample .env   # then add the Purseloam key
npm start             # http://localhost:3000/accounts/hl-current/transactions
```

Locally, the bank accounts come from `data/accounts.json`.

## Layout

- `src/app.js`: the routes, apart from the HTTP server (`src/server.js`), so the tests call them directly
- `src/transactions-page.js`: the transactions page
- `src/accounts.js`: our bank accounts, each with its Purseloam account id, currency and locale
- `src/purseloam/client.js`: the only code that talks to Purseloam
- `test/`: run by `npm test`, with Purseloam's answers recorded in `test/fixtures/purseloam/`

## Purseloam

- Console: https://console.purseloam.com/curlewstock
- API keys: https://console.purseloam.com/developers/keys
- API reference: https://docs.purseloam.com/api
- Status: https://status.purseloam.com
- Our notes on their API: [docs/purseloam-api.md](docs/purseloam-api.md),
  [docs/purseloam-transactions.md](docs/purseloam-transactions.md), and their changelog as of our last upgrade,
  [docs/purseloam-changelog.md](docs/purseloam-changelog.md)

The client takes a `fetch`; the tests give it one that answers from the recorded responses, so they never reach the
network.

Questions: feeds@curlewstock.dev

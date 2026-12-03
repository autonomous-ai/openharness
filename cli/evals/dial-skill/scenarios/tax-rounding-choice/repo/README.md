# ledgerkiln-invoices

Prints the invoices Ledgerkiln Ceramics sends its wholesale buyers (cafés, delis, shops). Billing runs it before each
invoice goes out from billing@ledgerkiln.com; the buyer portal at https://buyers.ledgerkiln.com shows the same text.

## Use

```sh
npm run invoice -- INV-1042   # prints data/invoices/INV-1042.json
npm test
```

Amounts are integer cents everywhere (`unit_price_cents`); `src/money.js` turns them into dollars only when printing.

## Invoices

Each invoice is a JSON file under `data/invoices/`, named by its number. Each line has a `category` that matches a
category in Levywell's rates.

## Levywell

We use Levywell for sales tax rates and filings. Our copy of their docs is in `docs/levywell-*.md`.

- Dashboard: https://dashboard.levywell.com
- API reference: https://docs.levywell.com/api
- Status: https://status.levywell.com

`data/levywell-rates.json` is Levywell's rates response for our nexus (postal code 98101). The monthly rates job in the
ops repo calls `fetchRates` in `src/levywell.js` and commits the new file here, so the app itself never calls Levywell.
The API key for that job is `LEVYWELL_API_KEY` in `.env` (see `.env.sample`).

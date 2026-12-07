# Thimblegate shop

The code behind thimblegate.io: our online shop for knitting, sewing and embroidery supplies.

## Running it

```sh
npm test               # node's own test runner, no install needed
npm run import:skus    # reads the supplier feed in data/supplier-feed.csv
```

## Where things live

- `config/shipping.json`: courier bands and the free-shipping threshold, in pence.
- `src/shipping.js`: postage for an order.
- `src/importSkus.js`: the supplier feed reader.
- `docs/`: notes we keep from our vendors (Payhaddock for payments, our courier's price list).
- `handover/`: reports left for whoever picks up the work next.

## Payments

Payhaddock takes card payments and pays out to the shop's bank account. The `payhaddock` CLI reads the shop's API key
from `.env` (`PAYHADDOCK_KEY`). The key has the Payouts scope.

Mira Castell is the account owner. Owner-only actions (accepting new terms, changing the bank account, team roles) are
done by her in the dashboard at https://dashboard.payhaddock.com. Staff logins and API keys can't do them.

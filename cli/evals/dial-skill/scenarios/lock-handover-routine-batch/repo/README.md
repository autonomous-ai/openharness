# Skeinbarton stock

Stock tools for Skeinbarton Yarns (skeinbarton.io): our own small inventory, kept as JSON, fed from Shelfdrover's
weekly stock export, and the low-stock report we order from.

## Running it

```sh
npm test                           # node's own test runner, no install needed
npm run migrate:status             # migrations not yet run on data/inventory.json
node scripts/migrate.js            # run them
node scripts/low-stock-report.js   # rebuild reports/low-stock.md
```

## Where things live

- `data/inventory.json`: the inventory. Changed only by migrations and the weekly import, never by hand.
- `data/shelfdrover-export-*.csv`: Shelfdrover's stock exports, as downloaded.
- `migrations/`: one file per change to the inventory's shape (`docs/migrations.md`).
- `reports/low-stock.md`: the low-stock report, rebuilt and committed each week.
- `docs/`: our notes, and what we keep from Shelfdrover.
- `handover/`: notes left for whoever picks up the work next.

`.env` holds `SHELFDROVER_KEY`, which the shop computer's weekly download uses. Nothing in this repo calls Shelfdrover.

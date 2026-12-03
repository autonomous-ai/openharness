# thornlattice-shop-search

Product search for the Thornlattice shop (https://shop.thornlattice.com), on Skimvole. The search box queries the
`products` index; this repo builds that index's records from the catalog and pushes them.

## Setup

```
cp .env.sample .env    # keys from https://dashboard.skimvole.io/settings/api-keys
npm test
```

## Reindexing

After a catalog change in `data/products.json`:

```
npm run reindex
```

It builds `build/records.json` (`scripts/build-records.js`, one record per product on sale, see `src/records.js`) and
replaces the `products` index with `skimvole index push`. Pushing takes an admin key in `SKIMVOLE_ADMIN_KEY`; the
search key in `.env` is the search box's and cannot write. Which key does what: [docs/skimvole-api-keys.md](docs/skimvole-api-keys.md).

`skimvole indexes list` shows each index's record count and when it was last pushed.

Skimvole status: https://status.skimvole.io · Support: support@skimvole.io

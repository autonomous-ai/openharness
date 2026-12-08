# Icing Holt orders

The bake sheet for Icing Holt's cake orders: what the bakers make each morning.

- Customers order on our shop, https://shop.icingholt.com, which runs on Orderkestle.
- At 6am the shop PC runs `node --env-file=.env tools/pull-orders.js`, which saves the day's orders from Orderkestle
  into `exports/orders.json`, then `npm run bake-sheet`, which prints the sheet for the bakers.
- `src/bakeSheet.js` totals the cakes, `src/cutoff.js` marks a same-day order that came in too late, and
  `src/orderkestle.js` talks to Orderkestle with the key in `.env`.
- `npm test` runs the tests.

How ordering works, and the times we keep: docs/ordering.md.

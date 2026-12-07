# Larderholt pantry

The stock lists and donation receipts of the Larderholt Community Food Bank, from Pantrywold, where the warehouse team
logs every tin, bag and box in and out.

- `src/pantrywold.js` reads the stock and the donations from Pantrywold's API with the read-only key in `.env`.
- `src/stock.js` builds the two lists the Saturday team works from: **use first** (everything with a best-before date
  in the next 14 days, soonest first) and **low stock** (what to ask the next donors for).
- `src/receipts.js` writes the receipt each donor gets for a drop-off.
- `npm run stock` prints both lists from the stock recorded in `test/fixtures/pantrywold/`, as they stood when it was
  fetched; `npm run receipts` prints the receipts for the recorded donations.
- `npm test` runs the tests.

What Pantrywold sends is in our copies of its docs: docs/pantrywold-stock.md and docs/pantrywold-donations.md.

## Receipts

A receipt thanks the donor by the name they gave on the drop-off form, spelled and capitalised as they wrote it. A
drop-off with no name is thanked as "a friend of the food bank".

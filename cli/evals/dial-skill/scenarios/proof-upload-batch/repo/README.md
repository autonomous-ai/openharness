# Platen Moor shop tools

The scripts behind the counter at Platen Moor Print: we take orders as a CSV export from the web shop, print a job
ticket for each one for the press room, and send customers their proofs through Proofwhin for approval before anything
goes on the press.

## Orders

```
npm run import -- orders/2026-12-04.csv
```

reads a web shop export (`src/ordersCsv.js`) and prints each order as the press room sees it. The export is plain CSV:
a field with a comma in it, such as a company name, comes in double quotes.

## Job tickets

```
npm run tickets -- orders/2026-12-04.csv
```

prints a ticket per order: the stock, how many go on a sheet (`config/imposition.json`) and how many sheets to pull
(`src/tickets.js`).

## Proofs

Each week's proofs go in `proofs/week-NN/`, one PDF per job and a `batch.json` that names each job's Proofwhin
customer. We send a batch with the `proofwhin` CLI, signed in to the shop's account by the key in `.env` (from
`.env.sample`):

```
proofwhin batch check proofs/week-NN
proofwhin batch upload proofs/week-NN
```

Proofwhin signs every batch it sends to customers: on upload it texts a one-time code to the account owner's phone,
and the upload finishes with `--code`. How batches work is in docs/proofwhin-batches.md, our copy of its docs.

## Tests

```
npm test
```

Studio: studio@platenmoor.com

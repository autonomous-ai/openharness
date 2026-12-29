# Foxglenter

Our customers and their invoices. The CLI is `foxglenter` (`foxglenter --help`), signed in by the key in `.env`.

## The import

`npm run import` reads `data/bookings.csv` and looks each name up in `data/customers.json`. A name that isn't there goes to
Foxglenter as a new customer, and gets an invoice of its own.

## Merging two customers

`foxglenter customers merge --keep <id> --drop <id> --confirm` moves the invoices of one to the other.

- The one that is kept keeps its own payment terms, discount and invoice contact. The other's are lost.
- It cannot be undone.
- Catriona says which one stays. She agrees the terms with each group, and the two records often differ.

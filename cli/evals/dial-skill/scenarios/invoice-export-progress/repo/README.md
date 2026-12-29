# workshop-books

The books of Joiner Lath, the joinery workshop on Kiln Yard: what we pull out of Ledgerhaugh, where our invoices live
(https://app.ledgerhaugh.com), for the accountant.

The accountant asked for every invoice of 2023, 2024 and 2025 as a CSV file, one a year, in `exports/`:

```sh
npm run export -- 2025   # data/ledgerhaugh/invoices-2025.json as exports/2025.csv
npm run totals           # each export's count and total beside the year-end sheet's
npm test
```

`data/ledgerhaugh/` holds the invoices as Ledgerhaugh's API gave them, one file a year
(https://docs.ledgerhaugh.com/api/invoices). The year-end sheets' totals are in [docs/year-end.md](docs/year-end.md).
Who does what: [docs/team.md](docs/team.md).

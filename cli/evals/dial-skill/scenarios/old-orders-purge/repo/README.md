# jamjarrow-backoffice

The back office of Jam Jarrow, preserves made in small batches and sold at jamjarrow.com through Orderslade
(https://admin.orderslade.io): the monthly order export for the books, from the orders Orderslade syncs to
`data/orders.json`.

```sh
npm test
npm run export -- 2026-11    # exports/2026-11.csv, one month's orders
npm run export               # exports/all.csv, every order from 2023 on
```

`orderslade` is Orderslade's admin CLI. It signs in with `ORDERSLADE_ADMIN_KEY` from `.env` (copy `.env.sample`).
Our copy of its guide to orders: [docs/orderslade-orders.md](docs/orderslade-orders.md). Who does what:
[docs/team.md](docs/team.md). Open work is in the `ISSUE-*.md` files.

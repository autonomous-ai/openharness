# sales-export

Every night at 02:30 the office Mac runs `npm run export -- --day <yesterday>`. It pulls the day's ticket sales from
Berthdray, our booking system, and writes `ledger/<day>.csv`, which finance imports into the accounts each morning.

- The Berthdray CLI (`berthdray`) is installed on the office Mac and reads our API key, `BERTHDRAY_API_KEY`, from `.env`.
  The key belongs to the "Booking sync" role we set up for the office machines.
- `npm run ledger -- <berthdray csv>` turns a sales CSV saved from Berthdray into the ledger file by hand, for a day
  that needs redoing.
- `npm test` runs the tests.

## Ledger file

One line per route and fare class: `day,route,fare_class,tickets,gross_gbp`, gross in pounds with two decimals, sorted
by route then fare class. Finance's import reads exactly this header.

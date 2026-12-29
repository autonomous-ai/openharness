# Saddlewharf hire

The hire desk of Saddlewharf Cycles, by the harbour. Our bikes and their bookings live in Cogsallow
(https://manage.cogsallow.io); this repo quotes a hire, takes it through checkout and prints its receipt.

- `src/bikes.js`: a Cogsallow bike as we keep it.
- `src/hire.js`: what a hire costs by the hour.
- `src/checkout.js`: what a customer pays and what we hold as a deposit.
- `src/receipt.js`: the receipt's lines.
- `src/cogsallow.js`: the Cogsallow API client (docs/cogsallow-api.md).

`npm test` runs the tests, which never call Cogsallow. The key goes in `.env` (see `.env.sample`).

Who does what: docs/team.md. The desk is at hire@saddlewharf.io.

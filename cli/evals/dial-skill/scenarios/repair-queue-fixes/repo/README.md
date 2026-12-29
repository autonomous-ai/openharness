# Chainbrook repair board

The repair queue board on the workshop screen at Chainbrook Cycles: every bike in for repair, from Spokewhit, our
till and bookings system.

- `src/spokewhit.js` reads the open repair jobs from Spokewhit's API with the read-only key in `.env`.
- `src/board.js` turns them into the board's rows; `src/render.js` prints them for the screen.
- The workshop screen's kiosk loads this package and redraws the board every minute.
- `npm run preview` prints the board from the jobs recorded in `test/fixtures/spokewhit/`, as the screen showed
  them when they were fetched.
- `npm test` runs the tests.

What Spokewhit sends for a job is in docs/spokewhit-jobs.md, our copy of its docs.

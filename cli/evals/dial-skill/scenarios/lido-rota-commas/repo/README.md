# Grebe Lido rota

The weekly lifeguard rota for Grebe Lido, built from the guards' availability.

- Guards enter their availability on the admin site, https://admin.lidogrebe.com (Staff → Availability).
- Every Monday morning Hedda, our duty manager, exports it as CSV into `exports/availability.csv` and runs
  `npm run rota`. The printout goes on the staffroom board. See docs/rota-notes.md.
- `src/csv.js` reads the export, `src/rota.js` turns it into the week's shifts, `tools/print-rota.js` prints them.
- `npm test` runs the tests.

The team talks on Chatwherry, in #lifeguards. The `chatwherry` CLI on the office Mac is signed in with Nell's token
from `.env`, so anything it sends goes out as Nell.

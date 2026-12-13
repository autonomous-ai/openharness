# Crumb Quay collection slips

Prints a slip for each click-and-collect order at Crumb Quay Café, on the thermal printer by the counter.

- Orders come from Tenderhob, our till and online ordering, through `src/tenderhob.js` with the key in `.env`.
- On the counter PC, `node --env-file=.env src/bridge.js` runs all day: it picks up each order as it turns ready and prints its slip.
- `src/slip.js` lays a slip out; `src/paper.js` knows how wide a line is on the paper in `config/printer.json`.
- `npm run preview` prints the slips of the orders recorded in `test/fixtures/tenderhob/` to the terminal.
- `npm test` runs the tests.

The printer and its paper: docs/printer.md.

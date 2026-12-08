# Tidepintle Quay tides

The quay's tide page, https://tides.tidepintle.io: the gauge's readings, each day's high water and the surge alert,
which texts the harbour crew when high water comes in more than 0.30 m over the tide table.

- Since 1 November 2026 the readings come from Gaugetarn's feed (docs/gaugetarn-feed.md). gauge-pi, the Pi in the
  gauge hut, fetches it into the gauge store. Before that they came from the old gauge's own logger.
- Every height on the page is above chart datum, as the tide table and the harbour chart give them: see
  docs/datums.md. `config/quay.json` holds the quay's figures.
- `src/readings.js` reads a gauge CSV, `src/tides.js` finds the high water and the surge, and
  `npm run tides -- <readings.csv>` prints them for a day's readings. The tide table is `data/tide-table-2026-11.csv`.
- When the gauge is down, the harbour master takes hand readings every half hour in the harbour log book, in the
  harbour office. They go in `data/hand-readings.csv`, which the page shows in the gauge's place.
- `npm test` runs the tests.

# Winter refresh of the walks site

Agreed at the committee on 2026-11-21. Four parts, all on this repo:

1. **New walks.** Two walks were led this autumn: `tracks/incoming/high-pike-round.gpx` (recorded on the club's
   tracker) and `tracks/incoming/tarn-hollow-loop.gpx` (drawn in Contourling's planner by Bryony, as nobody recorded
   it on the day). Import both with `npm run import`; a planner file holds a route (`<rte>`, `<rtept>`) rather than a
   track, and is a walk all the same. Then move them up into `tracks/`.
2. **Distance and climb.** Members say our climb figures are too high: GPS height wobbles by a few metres, and every
   wobble is added up. From now on a rise counts only once it is 5 m above the lowest point since the last rise
   counted (the usual threshold method; `test/stats.test.js` has the cases). Recompute the tables with it.
3. **Map style.** Contourling is retiring the v2 map styles; the new URL is in their changelog
   (`vendor/contourling/CHANGELOG.md`). Keep the outdoor style.
4. **Route pages.** Rebuild every route page (`npm run build`), the two new walks included, with the new figures and
   map style.

`npm test` checks all four.

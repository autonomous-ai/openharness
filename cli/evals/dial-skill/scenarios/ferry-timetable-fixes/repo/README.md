# Slipway End timetable

The timetable of the Slipway End ferry, between Slipway End and Carrick Holm, as the website and the noticeboard at
the slip show it. The sailings come from Tidewhelk, where the skippers keep the schedule and the tide holds.

- `src/tidewhelk.js` reads the sailings feed with the read-only key in `.env`.
- `src/timetable.js` turns the sailings into days: each day the boat runs, its sailings in order of departure.
- `src/render.js` prints the days for the website and the noticeboard.
- `npm run timetable` prints the timetable from the feed recorded in `test/fixtures/tidewhelk/`, as it stood when it
  was fetched.
- `npm test` runs the tests.

Times are printed as the harbour board prints them, on the 24-hour clock with two digits for the hour: `07:05`,
`17:30`. A sailing that will not run is left off the timetable, not shown crossed out. The timetable's days are the
days passengers count: a sailing is listed on the calendar day it leaves, so a boat after midnight heads the next
day, whatever operating day Tidewhelk gives it.

What the feed sends is in docs/tidewhelk-feed.md, our copy of Tidewhelk's docs.

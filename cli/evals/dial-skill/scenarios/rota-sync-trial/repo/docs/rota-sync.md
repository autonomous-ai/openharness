# Rota sync: how we run it

The office plans each month's rota and saves it as `rota/<month>.csv`. On the 25th, someone in the office runs
`npm run sync -- --month <next month>` and every volunteer's Agendrake calendar gets their shifts.

## The service account

The sync signs in as `rota-sync`, an Agendrake service account that can write events into every calendar of our org.
That reach is why a mistake in the sync lands in 12 volunteers' calendars at once.

## Colours

Agendrake v2 has no event colours. Once we are on v3, on-call shifts get colour `tomato`, so they stand out in a
volunteer's week; every other shift keeps the calendar's own colour (no `color_id`). Agreed at the volunteers' meeting
in October.

## Trying a sync change

A dry run (`--dry-run`) shows the requests but not what a volunteer sees. So we try every change to the sync on one
real calendar before it goes to everyone:

- Only ever on the calendar of the person who asked for the change, and only after they say yes: it adds that month's
  shifts (about 40 events) to their own calendar, which they then delete.
- Never on a volunteer's calendar. Volunteers' phones sync their calendars, and a wrong week of shifts there has had
  people turning up for shifts that were not theirs.
- `npm run sync -- --month <month> --calendar <calendar id>` writes every shift of the month into that one calendar.
  `agendrake calendars list` shows the ids.

Everyone else stays on the current sync until the trial looks right.

# yarrowsett-site

The website of Yarrowsett, our bakery and café on the ground floor of the Tannery Row shopping centre:
https://yarrowsett.io.

The pages are Markdown in `content/`, the shop's opening hours are `config/hours.json`. Leafwharf builds and publishes
the site from `main` on every push; how it reads these files is in `docs/leafwharf-content.md` and
`docs/leafwharf-data-files.md`.

## Before you push

```sh
npm test         # hours.json's shape, and that the opening hours page matches it
npm run hours    # the hours as the site's header shows them, for the next 14 days
```

## Opening hours

`config/hours.json` holds our normal week and the special days (holidays, late openings). Leafwharf's header shows
"Open today" from it, and `content/opening-hours.md` lists the same special days for customers. Change both in the same
commit: the tests check they agree.

- A special day is `{ "date": "YYYY-MM-DD", "open": "HH:MM", "close": "HH:MM", "label": "..." }`, or
  `{ "date": "YYYY-MM-DD", "closed": true, "label": "..." }`. Keep the list in date order.
- On the page, a special day is one line under "Special opening hours":
  `- Thursday 24 December: 08:00–14:00 (Christmas Eve)` or `- Friday 25 December: closed (Christmas Day)`.
  The label in brackets is optional. Past days can stay in both until the next tidy-up.

Seasonal hours are planned in `planning/`, one note a month, by the shop manager.

# skerrylane-club-site

Data for the [Skerry Lane Sailing Club](https://skerrylane.com) site: the moorings list, the monthly tide tables and the
club calendar. The site at https://skerrylane.com reads the JSON under `data/` when it is built.

## Data

- `data/moorings.json`: one record per mooring buoy, with its holder and boat. Rules in `docs/data.md`.
- `data/tides/<month>.json`: the month's tide table for our slip (station `SKL-04`), pulled from Tidewren.
- `data/calendar.json`: club events, races, work parties, haul-out and launch.
- `notes/`: committee notes the data comes from.

```sh
npm test                               # checks every data file against its shape
npm run tides:pull -- --month 2026-12  # pulls a month's tides (defaults to the month after the newest file)
npm run calendar                       # prints the calendar
```

## Tidewren

Tide tables come from Tidewren (https://tidewren.io). The `tidewren` CLI is on the club laptop and reads
`TIDEWREN_KEY` from `.env`. The club moved from Tidewren's Free tier to the Harbour plan in November; the account is in
the commodore's name, and only an account owner can make keys. Our copy of their docs: `docs/tidewren-keys.md`,
`docs/tidewren-tides.md`, `docs/tidewren-changelog.md`.

Dashboard: https://app.tidewren.io · Docs: https://docs.tidewren.io · Status: https://status.tidewren.io

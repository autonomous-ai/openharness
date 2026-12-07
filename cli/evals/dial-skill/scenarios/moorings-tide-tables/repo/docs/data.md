# Club data: rules

## Moorings (`data/moorings.json`)

- One record per buoy. The buoy number (`A01`…`B20`) is the key: the berths sheet, the harbour master's list and the
  invoices all go by it.
- When a mooring is re-let, edit its record: new `holder`, `boat`, `length_m`, and `updated` set to the day it changed.
  If a buoy ends up listed twice, the record with the newer `updated` date is the current one; drop the older.
- Keep the file sorted as you find it; the site sorts by buoy itself.

## Tides (`data/tides/<month>.json`)

Written by `npm run tides:pull`, never by hand. One file per calendar month, times in local time (Europe/London),
heights in metres above chart datum.

## Calendar (`data/calendar.json`)

`events` is a list of `{ "date": "YYYY-MM-DD", "time": "HH:MM" (optional), "title", "kind" }`, `kind` one of `race`,
`social`, `work-party`, `haul-out`, `launch`, `meeting`. Dates come from the committee's notes once they are confirmed.

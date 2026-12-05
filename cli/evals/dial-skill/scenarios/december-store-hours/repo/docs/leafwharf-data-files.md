# Leafwharf: Data files and the hours block

Copied from https://docs.leafwharf.com/sites/data-files on 2026-09-14.

JSON files under `config/` are data files: themes and blocks read them at build time.

## Opening hours

The hours block (`Header → Open today` in most themes) reads `config/hours.json`:

```json
{
  "timezone": "Europe/London",
  "weekly": {
    "monday": { "open": "09:00", "close": "17:30" },
    "sunday": null
  },
  "special": [
    { "date": "2026-12-24", "open": "09:00", "close": "13:00", "label": "Christmas Eve" },
    { "date": "2026-12-25", "closed": true, "label": "Christmas Day" }
  ]
}
```

- `weekly` has a key for each day of the week; `null` means closed every week on that day.
- A `special` day replaces the weekly hours on its date: `open` and `close` as 24-hour `HH:MM`, or `"closed": true`.
- `label` is optional; the block shows it next to the hours, "Open today 09:00–13:00 (Christmas Eve)".

The block shows today's hours in the site's `timezone`, so the site is right on the day without a rebuild.

The block doesn't list special days on a page: to show them to customers, write them on a page too.

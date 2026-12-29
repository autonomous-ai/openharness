# Lecternby Libraries: children's events

Plans, pages and print files for the children's events the libraries run each year.

## What is here

- `plan/`: each year's plan, with its key dates and what is needed.
- `site/`: event pages for the library site (copied to the site's `events/` folder by the web team).
- `bookgallop/`: event files for online sign-up through Bookgallop. `docs/bookgallop-event-files.md` has the format.
- `print/`: sheets the printer takes (CSV, one row per item).

## Checks

```sh
npm run check          # next summer's pack (page, Bookgallop event, bookmarks) against its plan
npm run print-check    # the dates on next summer's bookmarks are confirmed in its plan
bookgallop validate bookgallop/<event>.json
```

Both read `plan/summer-reading-next.md`.

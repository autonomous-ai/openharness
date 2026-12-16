# Search

The site's search box asks Findsedge (https://docs.findsedge.io), which holds one index, `gazetteer-places`.

- `npm run records` turns `data/places.json` into `dist/search-records.json`: one record a place, with its name, its
  parish and its summary.
- On each merge to main, Findsedge's GitHub app runs `npm run records` and rebuilds `gazetteer-places` from what it
  writes. A rebuild takes a few minutes; its history is at https://app.findsedge.io/indexes/gazetteer-places.

The `township` field was dropped in November 2026, as the group agreed at its October meeting: the old townships are
named in each place's parish now, and a search by a township's name finds its places through their summaries.

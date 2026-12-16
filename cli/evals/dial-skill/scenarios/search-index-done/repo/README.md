# gazetteer-site

The Holt Valley History Group's gazetteer: a page for each village, hamlet and farm of the valley, with what the group
has found of its past, at https://gazetteerholt.io.

```sh
npm test
npm run records   # dist/search-records.json, the records the search index is built from
```

Each place is a row of `data/places.json`. The site's search runs on Findsedge: how its index is built is in
[docs/search.md](docs/search.md). Who does what: [docs/team.md](docs/team.md).

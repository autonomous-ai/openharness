# Fell Beacon Walking Club: walks

The walks section of fellbeacon.io: a table of every walk and a page per walk with its map.

```sh
npm run import -- tracks/<walk>.gpx   # a GPX file into data/routes/
npm run build                         # site/tables.md and site/routes/*.html
npm test
```

`site/` is published as it is. Maps are drawn by Contourling (`config/site.json` holds the map style; the key is
`CONTOURLING_KEY` in `.env`, a key Contourling lets us show on public pages). Contourling's changelog is vendored in
`vendor/contourling/`; its CLI is `contourling`.

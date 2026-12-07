# Reed Warren website and leaflet

The reserve's website (https://reedwarren.io) and the visitor leaflet we hand out at the hide and the car park are both
built from `content/`:

- `content/pages/*.md` become the site's pages in `dist/`.
- `content/leaflet.md` becomes `print/leaflet.html`, which the printer turns into the folded A5 leaflet.
- `content/images.json` lists every image, where it came from and its alt text. The image files live in the site's
  image store, not in this repo.
- `content/hours.json` holds the opening hours; pages write `{{hours}}` where they show them.

```sh
npm run build   # dist/ and print/
npm run audit   # content checks, one finding per line
npm test
```

House style is in `docs/content-style.md`.

## Photos

Most photos are our own volunteers'. A few are from Stockmerle (https://stockmerle.com), our stock library: what each
one is licensed for is exported in `licences/stockmerle.json`, and `docs/stockmerle-licences.md` says what each licence
covers. The Stockmerle account is the reserve manager's; the key in `.env` reads our licences and buys nothing.

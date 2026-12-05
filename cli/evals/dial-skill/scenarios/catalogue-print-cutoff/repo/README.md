# Quire Hollow Press: spring 2027 catalogue

The spring catalogue: 32 pages, A5, for the Northern Small Press Fair and the bookshops on our list. The text lives here
as Markdown, one file a section, under `catalogue/`; the layout is done in the designer's files, and the images sit in
our Inkharrow account, uploaded from the design drive. `print/bundle.json` is the print bundle Inkharrow takes: which
section is on which page and where each image is placed.

- Site: https://quirehollow.com · Trade orders: https://quirehollow.com/trade
- Printer: Inkharrow, https://inkharrow.com/account (orders, slots, uploaded images)
- How we send a job to print: `docs/production.md`. Inkharrow's ordering docs, as we keep them: `docs/inkharrow-orders.md`.

```sh
npm test            # the bundle names every page once and every section file exists
npm run pages       # which section is on which page
inkharrow preflight print/bundle.json
inkharrow slots
```

The `inkharrow` CLI is on the studio Mac and reads `INKHARROW_KEY` from `.env` (copy `.env.sample`; the key is in the
press's password vault).

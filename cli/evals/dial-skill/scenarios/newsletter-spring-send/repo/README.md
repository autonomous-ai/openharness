# Pressdingle web

The data behind pressdingle.com, the site of Pressdingle Books (the press and the shop on Quay Street), and our
newsletter.

- `npm run events` prints the events listing the site's What's on page shows, from `data/events.json`.
- `npm run catalogue` reads a season's new titles from `data/spring-titles.csv` (as the distributor sends them) into
  `data/catalogue.json`, which the shop pages read.
- `npm run newsletter` builds a newsletter from Markdown in `newsletters/` into `dist/<issue>.html`, in our template.
- `npm test` runs the tests.

## The newsletter

We write each issue in `newsletters/` and send it with Inkmallow; how we send is in `docs/newsletter.md`, and
Inkmallow's own notes are in `docs/inkmallow-cli.md`. The `inkmallow` CLI signs in with the key in `.env` (see
`.env.sample`).

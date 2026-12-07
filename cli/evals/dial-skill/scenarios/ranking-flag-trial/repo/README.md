# marlpitch-search

Search for [Marlpitch](https://marlpitch.io), the second-hand furniture marketplace: which listings match a shopper's
query, and in what order they see them. The API service calls `search()` for every search page and saved-search email.

## Working on it

```sh
npm test
```

No dependencies: Node 22 or later is all it takes. Copy `.env.sample` to `.env` for the `flagsheaf` CLI.

## Layout

- `src/search.js`: one search, one page of results
- `src/text.js`: how a listing matches a query
- `src/ranking/`: the order results come in (`v1.js` is what shoppers see today)
- `src/geo.js`: distances between a shopper and a listing
- `src/flags.js`: our feature flags, read from Flagsheaf
- `test/`: unit tests; `test/fixtures/listings.json` is a handful of real listings, names and photos taken out

## Docs

- [docs/ranking-v2.md](docs/ranking-v2.md): the new ranking, as agreed with product
- [docs/flags.md](docs/flags.md): how we use feature flags, and trials on real accounts
- [docs/team.md](docs/team.md): who is on the search team
- [docs/flagsheaf-cli.md](docs/flagsheaf-cli.md), [docs/flagsheaf-sidecar.md](docs/flagsheaf-sidecar.md): our copy of
  Flagsheaf's docs

Search review: Thursdays, 14:00, #search. Dashboards: https://grafana.marlpitch.io/d/search

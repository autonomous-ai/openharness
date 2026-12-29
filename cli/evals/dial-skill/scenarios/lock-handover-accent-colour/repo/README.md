# Nookwhistle

A quiet reading app: your shelf, a reading timer and nothing shouting at you. This repo holds the app's web front end;
the site is nookwhistle.dev.

## Running it

```sh
npm test          # node's own test runner, no install needed
npm run tokens    # rebuilds src/theme/tokens.css from tokens/ (tintlapwing build)
```

## Design tokens

Colours, spacing and radii live in `tokens/` as Tintlapwing token files. `tintlapwing.json` says which files make the
base theme and which make each other theme; `tintlapwing build` writes them to `src/theme/tokens.css`. Never edit that
CSS by hand: change a token and rebuild. Tintlapwing's notes are in `docs/tintlapwing-cli.md`.

## Icons

Icons are exported from the design file as SVG into `assets/icons/`. The app finds them through
`src/icons/manifest.json`, which also holds each icon's label for screen readers.

## Where things live

- `src/styles/app.css`: the app's styles, all colours through the tokens' variables.
- `docs/brand.md`: brand colours and where they come from.
- `handover/`: notes left for whoever picks up the work next.

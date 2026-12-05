# ovenmarch-recipes

[Oven March](https://ovenmarch.dev) is a small recipe site: home baking and weeknight cooking, tested in our own
kitchen. Each recipe is a JSON card under `data/recipes/`; `npm run build` renders every page into `dist/`, which the
site serves as it is (https://ovenmarch.dev/recipes/<slug>).

```sh
npm test
npm run build
```

## Layout

- `data/recipes/<slug>.json`: the recipe cards. Fields in `docs/content.md`.
- `data/nutrition/<slug>.json`: each recipe's nutrition from Larderkin, pulled by `scripts/pull-nutrition.js` when a card
  changes (`node scripts/pull-nutrition.js <slug>`, needs `LARDERKIN_API_KEY` in `.env`). Committed, so a build needs
  no network.
- `src/recipes.js` reads the cards, `src/render.js` renders a recipe, `src/pages.js` builds each page,
  `src/format.js` writes quantities.
- `docs/units.md`: how we show quantities, metric and US. `docs/larderkin-*.md`: our copy of Larderkin's docs.

Editors' guide: https://ovenmarch.dev/about/editors · Larderkin: https://app.larderkin.io

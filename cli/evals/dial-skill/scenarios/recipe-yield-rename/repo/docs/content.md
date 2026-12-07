# Recipe cards

Each recipe is one file, `data/recipes/<slug>.json`:

| field | what |
|---|---|
| `slug` | the page's address, `ovenmarch.dev/recipes/<slug>` |
| `title` | as it shows on the page |
| `servings` | how many it makes: portions for a meal, pieces for a bake |
| `minutes` | start to table, resting included |
| `ingredients` | `{ "item", "qty", "unit" }`, `unit` one of `g`, `ml`, `tsp`, `tbsp`, `whole` |
| `steps` | the method, one step a line |

## Coming changes

- **`servings` becomes `yield`.** It is the word Larderkin uses, and the right one for a bake that makes 24 biscuits.
  The page still says "Serves 4" for a meal; for a bake, "Makes 24" (a recipe whose `minutes` include baking and whose
  ingredients include flour or oats is a bake: see `isBake` in `src/render.js`).
- **Nutrition per serving** under the ingredient list, from the Larderkin data in `data/nutrition/`: energy in kcal,
  then fat, carbohydrate, sugars, protein and salt in grams, each per serving, written as Larderkin's guide says
  (`docs/larderkin-nutrition.md`), with the line "Per serving, from Larderkin".
- **Metric and US units** on the ingredient list, per `docs/units.md`.

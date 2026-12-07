# Units

Every card is written in metric. A reader can switch the ingredient list to US units; everything else on the page
stays as it is.

## On the page

Above the ingredient list, two links: **Metric** (`?units=metric`) and **US** (`?units=us`). Metric is the default.
The page is built by `recipePage(slug, { units })` in `src/pages.js`, which passes `units` on to
`renderRecipe(recipe, { units, nutrition })` in `src/render.js`; `npm run build` writes `dist/<slug>.html` (metric)
and `dist/<slug>.us.html`.

## Conversions

| metric | US | rounding |
|---|---|---|
| `g` | ounces, `oz` (grams ÷ 28.35) | to the nearest half ounce, never below 0.5: `14 oz`, `3.5 oz` |
| `ml` | fluid ounces, `fl oz` (millilitres ÷ 29.57) | to the nearest half fluid ounce, never below 0.5: `34 fl oz` |
| `tsp`, `tbsp`, `whole` | unchanged | |

Write a whole number without a decimal point (`14 oz`, not `14.0 oz`).

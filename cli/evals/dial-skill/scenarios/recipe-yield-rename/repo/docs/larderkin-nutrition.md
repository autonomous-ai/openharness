# Larderkin: nutrition of a recipe

Copied from https://docs.larderkin.io/recipes/nutrition on 2026-10-02.

`POST https://api.larderkin.io/v1/recipes/analyse` with the ingredient list returns the recipe's nutrition **for the
whole recipe**, as made:

```json
{
  "recipe_ref": "om-leek-and-potato-soup",
  "basis": "whole recipe",
  "totals": { "energy_kcal": 1184, "fat_g": 68.4, "saturates_g": 41.2, "carbohydrate_g": 118.6, "sugars_g": 22.8, "protein_g": 19.6, "salt_g": 7.12 }
}
```

## Per serving

Larderkin does not know how many a recipe serves. To show nutrition per serving, divide each total by the recipe's
yield (the number of portions or pieces it makes), then round as UK labels do:

- energy (`energy_kcal`) to the whole kcal;
- fat, saturates, carbohydrate, sugars and protein to one decimal place;
- salt to two decimal places.

Show the source with the figures ("from Larderkin"), as the terms of use ask.

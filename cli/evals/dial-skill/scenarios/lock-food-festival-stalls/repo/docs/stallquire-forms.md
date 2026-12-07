# Stallquire forms

Kept from Stallquire's organiser docs (https://docs.stallquire.com/forms), form schema version 3.

An application form is a JSON file: `form` (its id), `title`, and `fields`, shown in order.

## Field types

| Type | Needs |
|---|---|
| `text`, `textarea` | `label` |
| `select` | `label`, and `options`: two or more `{ "label": ..., "value": ... }`. A select with `"priced": true` charges the trader the chosen option's `price_pence` on acceptance, so every option needs one above 0. |
| `checkbox` | `label`. With `"required": true` the trader must tick it to apply. |
| `statement` | `text`: shown as a paragraph, up to 600 characters. |

Field ids are lower case with underscores and unique in the form; option values likewise in their field.

## CLI

- `stallquire form lint [file]`: checks a form file (default `forms/stall-application.json`). Prints `Rejected: ...`
  for each problem and exits 1, or how many fields passed.
- `stallquire whoami`: the organiser account the key in `.env` (`STALLQUIRE_KEY`) belongs to.

Forms are published from the organiser dashboard, https://organise.stallquire.com.

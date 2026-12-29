# Traymantle menu import, version 3 (vendor notes)

Copied from https://developers.traymantle.com/menus/import-v3 on 2026-11-18. The till pulls our export from this repo
every night (Settings → Menu source).

```json
{
  "format": "menu-import",
  "version": 3,
  "location": "<location id>",
  "items": [ { … } ]
}
```

Each item:

| field | type | |
|---|---|---|
| `external_id` | string | yours; unique within the location |
| `name` | string | as shown on the till and receipts, up to 60 characters |
| `category` | string | a category id of the location |
| `price_pence` | integer | |
| `allergens` | array of strings | the item's allergens as codes from the table below, each once, sorted A to Z; `[]` for none. Required from version 3 |
| `available` | boolean | |

Allergen codes (the fourteen of UK and EU food law):

| code | allergen |
|---|---|
| `CEL` | celery |
| `CRU` | crustaceans |
| `EGG` | eggs |
| `FSH` | fish |
| `GLU` | cereals containing gluten |
| `LUP` | lupin |
| `MLK` | milk |
| `MOL` | molluscs |
| `MUS` | mustard |
| `NUT` | tree nuts |
| `PNT` | peanuts |
| `SES` | sesame |
| `SOY` | soya |
| `SUL` | sulphur dioxide and sulphites |

The till shows an item's allergens on the order screen and prints them on the kitchen ticket. An import with an
unknown code is refused whole.

`traymantle validate <file>` checks a file against this format on your machine, without sending it.

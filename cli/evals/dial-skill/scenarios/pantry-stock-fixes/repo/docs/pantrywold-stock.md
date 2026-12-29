# Pantrywold API: stock items

Our copy of https://docs.pantrywold.io/api/items, taken October 2026.

`GET https://api.pantrywold.io/v1/items` lists a pantry's stock items, 200 a page at most. Send the API key as
`Authorization: Bearer <key>`. `in_stock=true` leaves out items with nothing on hand. A page is
`{ "object": "list", "data": [...], "next_cursor": "..." }`; pass `cursor` for the next page until `next_cursor` is
`null`.

## The item object

| Field | Type | Meaning |
|---|---|---|
| `id` | string | Pantrywold's id for the item. |
| `sku` | string | The pantry's own code for the item, as on the shelf label. |
| `name` | string | The item, as the pantry named it. |
| `category` | string | `tins`, `dry`, `breakfast`, `drinks`, `toiletries`, `baby` or `other`. |
| `unit` | string | What one counts: `tin`, `pack`, `bag`, `bottle`, `box`. |
| `on_hand` | integer | How many are on the shelves now. |
| `reorder_level` | integer | The pantry's reorder level for the item: see below. |
| `best_before` | string or null | The earliest best-before date of the item's stock on hand: see below. `null` for items with none. |
| `updated_at` | timestamp | When the item last changed, ISO 8601, UTC. |

## Best-before dates

`best_before` is written as the date is printed on UK packaging, **day first**: `DD/MM/YYYY`, so `03/12/2026` is
3 December 2026. Pantrywold keeps it as the volunteer typed it at intake, always with two digits for the day and the
month.

## Reorder levels

An item is **low** when its `on_hand` is **at or below** its `reorder_level`. Pantrywold's own dashboard flags it the
moment the count reaches the level, so a pantry can ask for more before the shelf is bare. An item whose
`reorder_level` is `0` is never low.

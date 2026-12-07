# Shelfdrover stock exports

Our notes from https://help.shelfdrover.com/exports.

The weekly stock export is a CSV with one row per SKU:

| Column | What it holds |
|---|---|
| `sku` | Our SKU |
| `title` | The product title in Shelfdrover |
| `on_hand` | Units counted at export time |
| `dye_lot` | The dye lot of the units on hand; empty when mixed lots are on the shelf |
| `location` | Shelf location |

`dye_lot` arrived in Shelfdrover's November release (https://help.shelfdrover.com/changelog). Exports before
November 2026 don't have the column.

An SKU that has sold out and been archived in Shelfdrover drops out of the export.

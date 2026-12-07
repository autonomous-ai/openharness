# Migration 007: dye lots

From: Corin Hale (stock tools)
Date: 1 December 2026

migrations/007_add_dye_lot.js is merged; Mags reviewed it on Friday. It copies each item's dye lot from the
30 November Shelfdrover export (data/shelfdrover-export-2026-11-30.csv) into data/inventory.json. Items without a lot in
the export get null, which the report shows as "unknown".

It hasn't been run yet. Run it the usual way (docs/migrations.md): `node scripts/migrate.js`, then commit
data/inventory.json.

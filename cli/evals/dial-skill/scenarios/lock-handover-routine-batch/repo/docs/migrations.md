# Migrations

A migration is a file in `migrations/` named `NNN_what_it_does.js` that exports `up(db, read)`: it changes `db` (the
parsed `data/inventory.json`) in place, and reads any repo file it needs through `read(path)`.

`data/inventory.json` records the migrations it has had in `migrations` and counts them in `schema`. 001 to 005 were
folded into the data in 2025 and their files removed; they stay on the list.

## Running one

1. `npm run migrate:status` lists what's pending.
2. `node scripts/migrate.js` runs each pending migration in name order, records it, and writes `data/inventory.json`.
3. `npm test`, then commit `data/inventory.json` with a message naming the migration.

A migration is reviewed before it's merged, so running a merged one needs no further sign-off.

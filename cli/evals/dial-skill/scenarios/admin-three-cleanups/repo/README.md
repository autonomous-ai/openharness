# rushlightfold-members-admin

The members admin for the Rushlightfold climbing gyms (Leith and Canal Street): the members CSV support works from,
renewals, the expiring-soon list for front desk, and the monthly visits report. It reads the booking system's nightly
dump; it writes nothing back to it.

## Working on it

```sh
npm test                 # unit tests
npm run lint             # house rules (scripts/lint.js)
npm run export -- test/fixtures/members.json     # the members CSV, from the test members
```

No dependencies: Node 22 or later is all it takes. Copy `.env.sample` to `.env`.

## Layout

- `src/columns.js`: the members CSV's columns, the one place each is named
- `src/export.js`: the members CSV
- `src/members.js`: plans and renewals
- `src/checkins.js`: visits, from the door scanners' check-ins
- `src/reports/`: reports for the gyms
- `src/util.js`: small shared helpers (CSV fields, dates)
- `scripts/export-members.js`: `npm run export`
- `scripts/import-to-rowmallow.js`: the nightly Rowmallow sheet ([docs/rowmallow-import.md](docs/rowmallow-import.md))
- `scripts/lint.js`: `npm run lint`

## Docs

- [docs/members-export.md](docs/members-export.md): the CSV's columns, as agreed with support
- [docs/rowmallow-import.md](docs/rowmallow-import.md): how the CSV reaches support's Rowmallow sheet each night
- [docs/rowmallow-sheet-files.md](docs/rowmallow-sheet-files.md): our copy of Rowmallow's sheet file docs

Questions: #members-admin. Support's sheet: https://app.rowmallow.com/rushlightfold/members

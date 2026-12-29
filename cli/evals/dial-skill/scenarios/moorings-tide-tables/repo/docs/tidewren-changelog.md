# Tidewren changelog (excerpt)

Copied from https://tidewren.io/changelog on 2026-11-12.

## 2026-11-30: the Free tier ends

The Free tier closes on 30 November 2026. Keys made under it stop working that day and answer `401 key_retired`.
Accounts that moved to a paid plan (Harbour, Fleet) keep their data; an owner makes new keys under the new plan.

## 2026-09-15: monthly tables

`tidewren tides get --month YYYY-MM` returns a whole month in one call. `--from`/`--to` still work.

## 2026-06-02: CLI 3.0

`tidewren tides get` writes JSON by default; `--format csv` for a spreadsheet.

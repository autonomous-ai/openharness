# Leafwharf changelog (sites)

Copied from https://docs.leafwharf.com/changelog on 2026-09-14.

## 2026-09-02

- The hours block shows a special day's `label` next to its hours.
- Data files are checked at build time: a build with a broken `config/hours.json` fails and the last good build stays
  published.

## 2026-06-17

- `special` days in `config/hours.json` take `"closed": true`. Before, a closed day was `"open": null`.

## 2026-04-08

- Builds start within a minute of a push (was up to five).
